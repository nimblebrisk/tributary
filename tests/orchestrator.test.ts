import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { newTurn, type RunEvent } from '@shared/run'
import type { Member, Skill, Strengths, Turn } from '@shared/types'
import { Draft } from '../src/main/files/draft'
import { Folder } from '../src/main/files/folder'
import { extractJson, MAX_TASKS, parsePlan } from '../src/main/orchestrator/plan'
import { Resting } from '../src/main/orchestrator/rest'
import { assign, chooseLead, type PlannedTask } from '../src/main/orchestrator/route'
import { runTurn, type Generate } from '../src/main/orchestrator/run'
import { ProviderError } from '../src/main/providers/types'

const even: Strengths = { coding: 3, reasoning: 3, math: 3, writing: 3, knowledge: 3, quick: 3 }
const member = (id: string, strengths: Partial<Strengths> = {}): Member => ({
  id, connectionId: id, model: id, name: id, color: '#000', maxOutput: null, strengths: { ...even, ...strengths }
})
const step = (id: string, dependsOn: string[] = [], skill: Skill = 'coding'): PlannedTask => ({
  id, title: id, skill, instructions: `do ${id}`, dependsOn
})
const planJson = (...tasks: PlannedTask[]): string => JSON.stringify({ tasks })

describe('reading a plan', () => {
  it('finds JSON among reasoning tags, code fences and chatter', () => {
    expect(extractJson('<think>{"no":1}</think>Sure!\n```json\n{"a":{"b":2}}\n```')).toEqual({ a: { b: 2 } })
    expect(extractJson('no json')).toBeUndefined()
    expect(extractJson('{broken')).toBeUndefined()
  })
  it('rejects replies that are not a plan', () => {
    expect(parsePlan('{"tasks":[]}')).toBeNull()
    expect(parsePlan('{"tasks":[{"id":"a","skill":"juggling"}]}')).toBeNull()
  })
  it('drops links to missing tasks, to itself, and duplicates', () => {
    const plan = parsePlan(planJson(step('a', ['ghost', 'a']), step('a'), step('b', ['a', 'a'])))
    expect(plan?.map((t) => [t.id, t.dependsOn])).toEqual([['a', []], ['b', ['a']]])
  })
  it('breaks loops and puts every task after what it needs', () => {
    const plan = parsePlan(planJson(step('c', ['b']), step('a', ['b']), step('b', ['a'])))!
    expect(plan).toHaveLength(3)
    const seen = new Set<string>()
    for (const task of plan) {
      expect(task.dependsOn.every((id) => seen.has(id))).toBe(true)
      seen.add(task.id)
    }
  })
  it('caps the number of tasks', () => {
    expect(parsePlan(planJson(...Array.from({ length: 20 }, (_, i) => step(`t${i}`))))).toHaveLength(MAX_TASKS)
  })
})

describe('choosing who does what', () => {
  it('gives work to the highest rated', () => {
    const [task] = assign([step('a')], [member('x'), member('coder', { coding: 5 })])
    expect(task).toMatchObject({ memberId: 'coder', reason: 'Best on your team at coding (5/5).' })
  })
  it('spreads equal work around', () => {
    const tasks = assign([step('a'), step('b'), step('c')], [member('x'), member('y'), member('z')])
    expect(new Set(tasks.map((t) => t.memberId)).size).toBe(3)
  })
  it('never uses someone rated zero while anyone else is willing', () => {
    const tasks = assign([step('a'), step('b')], [member('no', { coding: 0 }), member('yes', { coding: 1 })])
    expect(tasks.map((t) => t.memberId)).toEqual(['yes', 'yes'])
  })
  it('uses the chosen lead, or the best at reasoning', () => {
    const team = [member('x'), member('thinker', { reasoning: 5 })]
    expect(chooseLead(team, 'x')?.id).toBe('x')
    expect(chooseLead(team, null)?.id).toBe('thinker')
    expect(chooseLead([], null)).toBeUndefined()
  })
})

describe('running a turn', () => {
  type Reply = string | Error
  interface Call { member: string; stage: 'plan' | 'task' | 'merge' | 'direct'; prompt: string }

  async function run(reply: (call: Call) => Reply | Promise<Reply>, options: { members?: Member[]; signal?: AbortSignal; maxParallel?: number; history?: Turn[]; resting?: Resting } = {}) {
    const calls: Call[] = []
    const events: RunEvent[] = []
    const members = options.members ?? [member('lead', { reasoning: 5 }), member('helper', { coding: 5 })]
    const signal = options.signal ?? new AbortController().signal
    const generate: Generate = async (who, request) => {
      const stage = request.schema ? 'plan'
        : request.system.includes('final answer') ? 'merge'
        : request.system.includes('member of a team') ? 'task' : 'direct'
      const call: Call = { member: who.id, stage, prompt: request.messages.at(-1)!.content }
      calls.push(call)
      const text = await reply(call)
      signal.throwIfAborted()
      if (text instanceof Error) throw text
      request.onText?.(text)
      request.onUsage?.({ input: 1, output: 2, cost: 0.5 })
      return { text, truncated: false }
    }
    const turn = await runTurn({
      turn: newTurn('t', 'the request', 'lead', 0), history: options.history ?? [], members,
      lead: chooseLead(members, null)!, maxParallel: options.maxParallel ?? 4, ...(options.resting && { resting: options.resting }),
      generate, emit: (event) => events.push(event), signal
    })
    return { turn, calls, events }
  }

  it('plans, works, then merges, passing earlier results along', async () => {
    const { turn, calls } = await run(({ stage, prompt }) =>
      stage === 'plan' ? planJson(step('a'), step('b', ['a'])) : stage === 'merge' ? 'final' : prompt.includes('do a') ? 'RESULT-A' : 'RESULT-B')
    expect(turn).toMatchObject({ status: 'done', answer: 'final', tokens: { input: 4, output: 8 }, cost: { dollars: 2, complete: true } })
    expect(calls.map((c) => c.stage)).toEqual(['plan', 'task', 'task', 'merge'])
    expect(calls[1]!.prompt).not.toContain('RESULT-A')
    expect(calls[2]!.prompt).toContain('RESULT-A')
    expect(calls[3]!.prompt).toMatch(/RESULT-A[\s\S]*RESULT-B/)
  })

  it('answers directly, without merging, when there is one task', async () => {
    const { turn, calls } = await run(({ stage }) => (stage === 'plan' ? planJson(step('a')) : 'hello'))
    expect(calls.map((c) => c.stage)).toEqual(['plan', 'direct'])
    expect(turn).toMatchObject({ status: 'done', answer: 'hello' })
  })

  it('skips planning for a team of one', async () => {
    const { calls } = await run(() => 'hi', { members: [member('solo')] })
    expect(calls.map((c) => c.stage)).toEqual(['direct'])
  })

  it('still answers when the plan is unusable or planning fails', async () => {
    for (const bad of ['sorry, no', new ProviderError('rate', 'Too busy.')]) {
      const { turn } = await run(({ stage }) => (stage === 'plan' ? bad : 'answer'))
      expect(turn).toMatchObject({ status: 'done', answer: 'answer' })
      expect(turn.notes).toHaveLength(1)
    }
  })

  it('asks again when the lead answers instead of planning', async () => {
    let asked = 0
    const { turn, calls } = await run(({ stage }) => (stage === 'plan' ? (asked++ === 0 ? '## The answer is 42' : planJson(step('a'), step('b'))) : 'x'))
    expect(calls.filter((c) => c.stage === 'plan').map((c) => c.member)).toEqual(['lead', 'lead'])
    expect(calls[0]!.prompt).toMatch(/the request[\s\S]*Don't answer it/)
    expect(calls[1]!.prompt).toContain("wasn't a plan")
    expect(turn.tasks).toHaveLength(2)
    expect(turn.notes).toEqual([])
  })

  it('lets a teammate plan when the lead can’t', async () => {
    for (const [bad, tries] of [['sorry, no', 2], [new ProviderError('rate', 'Too busy.'), 1]] as const) {
      const { turn, calls } = await run(({ stage, member: who }) => (stage !== 'plan' ? 'x' : who === 'lead' ? bad : planJson(step('a'), step('b'))))
      expect(calls.filter((c) => c.stage === 'plan').map((c) => c.member)).toEqual([...Array(tries).fill('lead'), 'helper'])
      expect(turn.tasks).toHaveLength(2)
      expect(turn.notes[0]).toContain('helper split this up')
    }
  })

  it('doesn’t shop a refused plan around', async () => {
    const { calls } = await run(({ stage }) => (stage === 'plan' ? new ProviderError('refused', 'Declined.') : 'x'))
    expect(calls.filter((c) => c.stage === 'plan')).toHaveLength(1)
  })

  it('runs independent tasks at the same time, up to the limit', async () => {
    let now = 0
    let peak = 0
    await run(async ({ stage }) => {
      if (stage === 'plan') return planJson(step('a'), step('b'), step('c'), step('d'))
      if (stage === 'merge') return 'x'
      peak = Math.max(peak, ++now)
      await new Promise((resolve) => setTimeout(resolve, 5))
      now--
      return 'x'
    }, { maxParallel: 2 })
    expect(peak).toBe(2)
  })

  it('hands a failed task to the next best, and drops the partial text', async () => {
    const { turn } = await run(({ stage, member: who }) =>
      stage === 'plan' ? planJson(step('a')) : who === 'helper' ? new ProviderError('offline', 'Down.') : 'rescued')
    expect(turn).toMatchObject({ status: 'done', answer: 'rescued' })
    expect(turn.tasks[0]).toMatchObject({ status: 'done', memberId: 'lead', handoffs: [{ memberName: 'helper', error: 'Down.' }] })
  })

  it('does not shop a refusal around to other providers', async () => {
    const { turn, calls } = await run(({ stage }) => (stage === 'plan' ? planJson(step('a')) : new ProviderError('refused', 'Declined.')))
    expect(calls.filter((c) => c.stage === 'direct')).toHaveLength(1)
    expect(turn).toMatchObject({ status: 'failed', error: 'Declined.' })
  })

  it('skips what depended on a failure and tells the lead what is missing', async () => {
    const { turn, calls } = await run(({ stage, prompt }) =>
      stage === 'plan' ? planJson(step('a'), step('b', ['a']), step('c'))
        : stage === 'merge' ? 'partial' : prompt.includes('do a') ? new ProviderError('other', 'Nope.') : 'fine')
    expect(turn.tasks.map((t) => [t.id, t.status])).toEqual([['a', 'failed'], ['c', 'done'], ['b', 'skipped']].toSorted((x, y) => turn.tasks.findIndex((t) => t.id === x[0]) - turn.tasks.findIndex((t) => t.id === y[0])))
    expect(turn).toMatchObject({ status: 'done', answer: 'partial' })
    expect(calls.at(-1)!.prompt).toContain('<missing title="a">')
  })

  it('keeps the work if combining it fails', async () => {
    const { turn } = await run(({ stage, prompt }) =>
      stage === 'plan' ? planJson(step('a'), step('b')) : stage === 'merge' ? new ProviderError('rate', 'Busy.') : prompt.includes('do a') ? 'AAA' : 'BBB')
    expect(turn.status).toBe('done')
    expect(turn.answer).toMatch(/AAA[\s\S]*BBB/)
    expect(turn.notes[0]).toContain('uncombined')
  })

  it('lets a teammate combine the results when the lead can’t', async () => {
    const { turn, calls } = await run(({ stage, member: who }) =>
      stage === 'plan' ? planJson(step('a'), step('b')) : stage === 'merge' && who === 'lead' ? new ProviderError('rate', 'Busy.') : stage === 'merge' ? 'combined' : 'part')
    expect(calls.filter((c) => c.stage === 'merge').map((c) => c.member)).toEqual(['lead', 'helper'])
    expect(turn).toMatchObject({ status: 'done', answer: 'combined', notes: ['helper put this together, because lead couldn\'t. Busy.'] })
  })

  it('goes to others first for a while after someone has a problem', async () => {
    let now = 0
    const resting = new Resting(() => now)
    const answer = (broken: boolean) => ({ stage, member: who }: Call): Reply =>
      broken && who === 'helper' ? new ProviderError('offline', 'Down.') : stage === 'plan' ? planJson(step('a')) : 'ok'
    const whoWorked = async (broken: boolean) => (await run(answer(broken), { resting })).calls.filter((c) => c.stage === 'direct').map((c) => c.member)
    expect(await whoWorked(true)).toEqual(['helper', 'lead'])
    expect(await whoWorked(false)).toEqual(['lead'])
    expect((await run(answer(false), { resting })).turn.tasks[0]!.reason).toBe('The only one on your team (skipping helper after a problem).')
    now = 121_000
    expect(await whoWorked(false)).toEqual(['helper'])
  })

  it('still uses someone who had a problem when there is nobody else', async () => {
    const resting = new Resting()
    const solo = { members: [member('solo')], resting }
    await run(() => new ProviderError('rate', 'Busy.'), solo)
    expect((await run(() => 'hi', solo)).turn.answer).toBe('hi')
    expect(resting.has(solo.members[0]!)).toBe(false)
  })

  it('tells the team about earlier answers that were stopped or failed', async () => {
    const past = (status: Turn['status'], answer: string): Turn => ({ ...newTurn('p', 'a story', 'lead', 0), status, answer })
    const seen: string[][] = []
    const members = [member('solo')]
    await runTurn({
      turn: newTurn('t', 'who is it?', 'solo', 0), members, lead: members[0]!, maxParallel: 1, emit: () => {}, signal: new AbortController().signal,
      history: [past('stopped', 'Elias lit the lamp'), past('failed', ''), past('done', '')],
      generate: async (_, { messages }) => { seen.push(messages.map((m) => m.content)); return { text: 'Elias', truncated: false } }
    })
    expect(seen[0]).toEqual([
      'a story', expect.stringMatching(/^Elias lit the lamp\n\n\[The user stopped/), 'a story', expect.stringMatching(/^\[Something went wrong/), 'who is it?'
    ])
  })

  it('stops promptly and marks unfinished tasks', async () => {
    const abort = new AbortController()
    const { turn } = await run(({ stage }) => {
      if (stage === 'plan') return planJson(step('a'), step('b', ['a']))
      abort.abort()
      return 'x'
    }, { signal: abort.signal })
    expect(turn.status).toBe('stopped')
    expect(turn.tasks.map((t) => t.status)).toEqual(['stopped', 'stopped'])
  })
})

describe('working with files', () => {
  let root: string
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'tributary-run-')))
    await writeFile(join(root, 'notes.txt'), 'hello')
  })
  afterAll(() => rm(root, { recursive: true }))

  type Act = (who: string, use: (tool: string, input: object) => Promise<string>) => Promise<string>
  async function run(tasks: PlannedTask[], act: Act) {
    const members = [member('lead', { reasoning: 5 }), member('helper', { coding: 5 })]
    const prompts: string[] = []
    const generate: Generate = async (who, request) => {
      prompts.push(request.system + request.messages.at(-1)!.content)
      if (request.schema) return { text: planJson(...tasks), truncated: false }
      const text = await act(who.id, async (name, input) => request.tools!.find((t) => t.name === name)!.run(input as never))
      if (text) request.onText?.(text)
      return { text, truncated: false }
    }
    const turn = await runTurn({
      turn: newTurn('t', 'do it', 'lead', 0, root), history: [], members, lead: members[0]!, maxParallel: 4,
      draft: new Draft(new Folder(root)), generate, emit: () => {}, signal: new AbortController().signal
    })
    return { turn, prompts }
  }

  it('tells the planner what files there are, and reports activity and changes', async () => {
    const { turn, prompts } = await run([step('a')], async (_, use) => {
      await use('read_file', { path: 'notes.txt', from_line: 1 })
      await use('edit_file', { path: 'notes.txt', old_text: 'hello', new_text: 'goodbye' })
      return '' // finished without saying anything
    })
    expect(prompts[0]).toContain('<files>\nnotes.txt\n</files>')
    expect(turn).toMatchObject({ status: 'done', answer: 'Changed notes.txt.', changes: [{ path: 'notes.txt', before: 'hello', after: 'goodbye' }] })
    expect(turn.tasks[0]!.activity).toEqual(['Read notes.txt', 'Edited notes.txt'])
  })

  it('tells each member which parts belong to teammates', async () => {
    const { prompts, turn: { tasks } } = await run([step('one'), step('two')], async () => 'ok')
    const about = (id: string) => prompts.find((text) => text.includes(`<your_task title="${tasks.find((t) => t.id === id)!.title}"`))!
    expect(about('one')).toContain(`leave them alone:\n- ${tasks[1]!.title}\n`)
    expect(about('two')).toContain(`leave them alone:\n- ${tasks[0]!.title}\n`)
  })

  it('shows the lead the real differences when combining', async () => {
    const { prompts } = await run([step('one'), step('two')], async (who, use) => {
      if (who === 'helper') await use('write_file', { path: 'new.txt', content: 'fresh\n' + 'x'.repeat(9000) }).catch(() => {})
      return 'ok'
    })
    expect(prompts.at(-1)).toContain('<change file="new.txt" kind="new">\n@@ -0,0 +1,2 @@\n+fresh')
    expect(prompts.at(-1)).toContain('[more changes not shown]')
  })

  it('drops half-finished edits when handing a task over', async () => {
    const { turn } = await run([step('a')], async (who, use) => {
      await use('write_file', { path: `${who}.txt`, content: who })
      if (who === 'helper') throw new ProviderError('offline', 'Down.')
      return 'ok'
    })
    expect(turn.changes.map((c) => c.path)).toEqual(['lead.txt'])
    expect(turn.tasks[0]!.activity).toEqual(['Wrote lead.txt'])
  })
})
