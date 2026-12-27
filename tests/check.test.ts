import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyEvent, newTurn, type RunEvent } from '@shared/run'
import { ConversationSchema, SettingsSchema, DEFAULT_SETTINGS, type Member, type Strengths } from '@shared/types'
import { Draft } from '../src/main/files/draft'
import { Folder } from '../src/main/files/folder'
import { parseVerdict } from '../src/main/orchestrator/check'
import { runTurn, type Generate } from '../src/main/orchestrator/run'
import { ProviderError } from '../src/main/providers/types'

const even: Strengths = { coding: 3, reasoning: 3, math: 3, writing: 3, knowledge: 3, quick: 3 }
const member = (id: string, strengths: Partial<Strengths> = {}): Member => ({
  id, connectionId: id, model: id, name: id, color: '#000', maxOutput: null, strengths: { ...even, ...strengths }
})
const good = JSON.stringify({ review: 'Fine.', verdict: 'good', problem: '' })
const bad = (problem: string): string => JSON.stringify({ review: 'Hm.', verdict: 'problem', problem })

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'tributary-check-')))
  await writeFile(join(root, 'sum.py'), 'total = 0\nfor n in ns:\n    total = n\n')
})
afterEach(() => rm(root, { recursive: true }))

type Use = (tool: string, input: object) => Promise<string>
interface Script {
  /** Called for each piece of work: 0 is the first attempt, 1 the correction. */
  work?: (attempt: number, use: Use, who: string) => Promise<string>
  check?: (attempt: number, who: string) => string | Promise<string>
  members?: Member[]
  tasks?: { id: string; dependsOn?: string[] }[]
  checkWork?: boolean
  signal?: AbortSignal
}

const edit = (use: Use, from: string, to: string): Promise<string> => use('edit_file', { path: 'sum.py', old_text: from, new_text: to })

async function run(script: Script) {
  const members = script.members ?? [member('author', { coding: 5 }), member('checker', { coding: 4 }), member('lead', { reasoning: 5, coding: 3 })]
  const calls: { who: string; stage: string; system: string; messages: { role: string; content: string }[] }[] = []
  const events: RunEvent[] = []
  const attempts = { work: 0, check: 0 }
  const generate: Generate = async (who, request) => {
    const stage = request.schema?.name ?? (request.system.includes('final answer') ? 'merge' : 'work')
    calls.push({ who: who.id, stage, system: request.system, messages: request.messages })
    let text = 'merged'
    if (stage === 'plan') {
      const tasks = (script.tasks ?? [{ id: 'fix' }]).map(({ id, dependsOn = [] }) => ({ id, title: id, skill: 'coding', instructions: `do ${id}`, dependsOn }))
      text = JSON.stringify({ tasks })
    } else if (stage === 'verdict') text = await (script.check ?? (() => good))(attempts.check++, who.id)
    else if (stage === 'work') {
      const use: Use = (name, input) => request.tools!.find((tool) => tool.name === name)!.run(input as never)
      text = await (script.work ?? ((_, u) => edit(u, 'total = n', 'total += n').then(() => 'Fixed the sum.')))(attempts.work++, use, who.id)
    }
    script.signal?.throwIfAborted()
    request.onText?.(text)
    return { text, tokens: { input: 1, output: 1 }, truncated: false }
  }
  const start = newTurn('t', 'fix the sum', 'lead', 0, root)
  const turn = await runTurn({
    turn: start, history: [], members, lead: members.at(-1)!, maxParallel: 4, checkWork: script.checkWork ?? true,
    draft: new Draft(new Folder(root)), generate, emit: (event) => events.push(event), signal: script.signal ?? new AbortController().signal
  })
  expect(events.reduce(applyEvent, start)).toEqual(turn)
  return { turn, task: turn.tasks[0]!, calls, events, stages: calls.map((call) => `${call.who}:${call.stage}`) }
}

describe('checking each other’s work', () => {
  it('has the next best member look at the request and the exact changes', async () => {
    const { turn, task, stages, calls } = await run({})
    expect(stages).toEqual(['lead:plan', 'author:work', 'checker:verdict'])
    expect(task).toMatchObject({ status: 'done', check: { status: 'passed', memberName: 'checker', problem: '', note: '' } })
    expect(turn).toMatchObject({ status: 'done', answer: 'Fixed the sum.' })
    const shown = calls.at(-1)!.messages.at(-1)!.content
    for (const part of ['fix the sum', '-    total = n\n+    total += n', '<file_after_changes name="sum.py">\ntotal = 0', 'Fixed the sum.']) expect(shown).toContain(part)
  })

  it('sends a mistake back once, then checks again', async () => {
    const { turn, task, stages, calls } = await run({
      work: async (attempt, use) => {
        await edit(use, attempt === 0 ? 'total = n' : 'total -= n', attempt === 0 ? 'total -= n' : 'total += n')
        return attempt === 0 ? 'Subtracts them.' : 'Adds them.'
      },
      check: (attempt) => (attempt === 0 ? bad('It subtracts.') : good)
    })
    expect(stages).toEqual(['lead:plan', 'author:work', 'checker:verdict', 'author:work', 'checker:verdict'])
    expect(task.check).toMatchObject({ status: 'fixed', problem: 'It subtracts.' })
    expect(turn.answer).toBe('Adds them.')
    expect(turn.changes[0]!.after).toContain('total += n')
    // The author sees its own work and the problem. The second check sees both sets of edits as one, and what was wrong.
    expect(calls[3]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(calls[3]!.messages.at(-1)!.content).toContain('It subtracts.')
    expect(calls[4]!.messages.at(-1)!.content).toContain('-    total = n\n+    total += n')
    expect(calls[4]!.messages.at(-1)!.content).toContain('<earlier_problem>\nIt subtracts.')
  })

  it('stops after one correction and shows what is still wrong', async () => {
    const { turn, task, stages } = await run({
      work: async (attempt, use) => (await edit(use, attempt === 0 ? 'total = n' : 'total -= n', attempt === 0 ? 'total -= n' : 'total *= n'), 'ok'),
      check: (attempt) => bad(attempt === 0 ? 'It subtracts.' : 'It multiplies.')
    })
    expect(stages.filter((s) => s.endsWith('verdict'))).toHaveLength(2)
    expect(task).toMatchObject({ status: 'done', check: { status: 'concern', problem: 'It multiplies.' } })
    expect(turn.status).toBe('done')
  })

  it('keeps the original work when the author disagrees, or the correction fails', async () => {
    const disagrees = await run({ work: async (attempt, use) => (attempt === 0 ? edit(use, 'total = n', 'total += n').then(() => 'First.') : 'Still right.'), check: () => bad('Nope.') })
    expect(disagrees.task.check).toMatchObject({ status: 'concern', note: expect.stringContaining('disagreed') })
    expect(disagrees.stages.filter((s) => s.endsWith('verdict'))).toHaveLength(1)
    expect(disagrees.turn.answer).toBe('First.')

    const fails = await run({
      work: async (attempt, use) => {
        await edit(use, attempt === 0 ? 'total = n' : 'total += n', attempt === 0 ? 'total += n' : 'broken')
        if (attempt === 1) throw new ProviderError('offline', 'Down.')
        return 'First.'
      },
      check: () => bad('Nope.')
    })
    expect(fails.task).toMatchObject({ status: 'done', handoffs: [], check: { status: 'concern', problem: 'Nope.', note: expect.stringContaining('Down.') } })
    expect(fails.turn.changes[0]!.after).toContain('total += n')
    expect(fails.turn.answer).toBe('First.')
  })

  it('only checks file changes, and only when switched on', async () => {
    const talk = await run({ work: async () => 'Just an answer.' })
    expect(talk.task.check).toBeNull()
    const undone = await run({ work: async (_, use) => (await edit(use, 'total = n', 'x'), await edit(use, 'x', 'total = n'), 'ok') })
    expect(undone.task.check).toBeNull()
    const off = await run({ checkWork: false })
    expect(off.task.check).toBeNull()
    expect(off.stages).toEqual(['lead:plan', 'author:work'])
  })

  it('says why nobody checked', async () => {
    const alone = await run({ members: [member('solo')] })
    expect(alone.task).toMatchObject({ status: 'done', check: { status: 'skipped', note: 'Checking needs a second AI on your team.' } })
    // A weak model approves anything, so it isn't asked.
    const weak = await run({ members: [member('author', { coding: 5 }), member('lead', { coding: 2, reasoning: 5 })] })
    expect(weak.task.check).toMatchObject({ status: 'skipped', note: 'Nobody else on your team is rated 3 or higher for coding.' })
    expect(weak.stages).not.toContain('lead:verdict')
  })

  it('asks one other member if the first can’t give a verdict, but not after a refusal', async () => {
    const unclear = await run({ check: (attempt) => (attempt === 0 ? 'Looks fine to me!' : good) })
    expect(unclear.stages.slice(2)).toEqual(['checker:verdict', 'lead:verdict'])
    expect(unclear.task.check).toMatchObject({ status: 'passed', memberName: 'lead' })
    const never = await run({ check: () => 'Looks fine to me!' })
    expect(never.task).toMatchObject({ status: 'done', check: { status: 'skipped', memberName: '', note: expect.stringContaining('clear verdict') } })
    const refused = await run({ check: () => { throw new ProviderError('refused', 'Declined.') } })
    expect(refused.stages.slice(2)).toEqual(['checker:verdict'])
    expect(refused.task.check).toMatchObject({ status: 'skipped', note: 'Declined.' })
  })

  it('makes later steps wait for the check, and tells the lead what is still open', async () => {
    const { turn, stages, calls } = await run({
      tasks: [{ id: 'a' }, { id: 'b', dependsOn: ['a'] }],
      work: async (attempt, use) => (attempt === 0 ? edit(use, 'total = n', 'total -= n').then(() => 'did a') : 'no change'),
      check: () => bad('It subtracts.')
    })
    expect(stages.slice(1)).toEqual(['author:work', 'checker:verdict', 'author:work', 'author:work', 'lead:merge'])
    expect(turn.tasks.map((t) => t.check?.status)).toEqual(['concern', undefined])
    expect(calls.at(-1)!.messages.at(-1)!.content).toContain('<open_problem title="a">It subtracts.</open_problem>')
  })

  it('keeps finished work when stopped during a check or a correction', async () => {
    const during = new AbortController()
    const checking = await run({ signal: during.signal, check: () => { during.abort(); return good } })
    expect(checking.turn.status).toBe('stopped')
    expect(checking.task).toMatchObject({ status: 'done', check: { status: 'skipped' } })
    expect(checking.turn.changes).toHaveLength(1)

    const later = new AbortController()
    const fixing = await run({
      signal: later.signal, check: () => bad('Nope.'),
      work: async (attempt, use) => {
        await edit(use, attempt === 0 ? 'total = n' : 'total += n', attempt === 0 ? 'total += n' : 'half done')
        if (attempt === 1) later.abort()
        return 'ok'
      }
    })
    expect(fixing.task).toMatchObject({ status: 'done', check: { status: 'concern', problem: 'Nope.' } })
    expect(fixing.turn.changes[0]!.after).toContain('total += n')
  })

  it('shows as much of a long change as fits, and says the check was partial', async () => {
    const { task, calls } = await run({ work: async (_, use) => (await use('write_file', { path: 'big.txt', content: 'line\n'.repeat(20_000) }), 'ok') })
    expect(calls.at(-1)!.messages.at(-1)!.content.length).toBeLessThan(32_000)
    expect(task.check).toMatchObject({ status: 'passed', note: expect.stringContaining('too long') })
  })
})

describe('reading a verdict', () => {
  it('takes only a clear one', () => {
    expect(parseVerdict(good)).toBe('')
    expect(parseVerdict('<think>{"verdict":"good"}</think>```json\n' + bad('Wrong sign.') + '\n```')).toBe('Wrong sign.')
    expect(parseVerdict('{"review":"The sign is wrong.","verdict":"problem","problem":""}')).toBe('The sign is wrong.')
    // Unescaped quotes around code, as a real model sent them.
    expect(parseVerdict('{"review":"Added `add("--v", action="store_true")` to it.","verdict":"good","problem":""}')).toBe('')
    expect(parseVerdict('{"review":"x","verdict":"problem","problem":"Uses "store_false" there."}')).toBe('Uses "store_false" there.')
    expect(parseVerdict('{"review":"say "verdict":"good" or","verdict":"problem","problem":"x"}')).toBeNull()
    for (const unclear of ['', 'good', '{"verdict":"maybe","review":"","problem":""}', '{"review":"","verdict":"problem","problem":" "}']) expect(parseVerdict(unclear)).toBeNull()
  })
})

describe('telling edits apart', () => {
  it('gives each task only its own changes, even to a shared file', async () => {
    const draft = new Draft(new Folder(root))
    await draft.edit('sum.py', 'total = 0', 'total = 1', 'a')
    await draft.edit('sum.py', 'total = n', 'total += n', 'b')
    await draft.edit('sum.py', 'total = 1', 'total = 2', 'a')
    const lines = (...tasks: string[]) => draft.changesBy(...tasks).map(({ before, after }) => [before!.split('\n')[0], after.split('\n')[0], after.includes('+=')])
    expect(lines('b')).toEqual([['total = 1', 'total = 1', true]])
    expect(lines('a')).toEqual([['total = 0', 'total = 1', false], ['total = 1', 'total = 2', true]])
    expect(lines('a', 'b')).toEqual([['total = 0', 'total = 2', true]])
    expect(await readdir(root)).toEqual(['sum.py'])
  })
})

describe('saved data from before checks', () => {
  it('still opens, with checking on', () => {
    const { checkWork: _, ...old } = DEFAULT_SETTINGS
    expect(SettingsSchema.parse(old).checkWork).toBe(true)
    const task = {
      id: 'a', title: 'a', skill: 'coding', instructions: '', dependsOn: [], memberId: null, memberName: '', color: '', reason: '',
      status: 'done', output: '', error: null, handoffs: [], notes: []
    }
    const conversation = { id: 'c', title: 't', createdAt: 0, updatedAt: 0, turns: [{ ...newTurn('t', 'p', 'l', 0), tasks: [task] }] }
    expect(ConversationSchema.parse(conversation).turns[0]!.tasks[0]!.check).toBeNull()
  })
})
