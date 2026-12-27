import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { costOf, formatCost, isFree, priceOf } from '@shared/prices'
import { DEFAULT_SETTINGS, type Connection, type Member, type ProviderKind } from '@shared/types'
import type { GenerateRequest, Provider } from '../src/main/providers/types'
import { Runs } from '../src/main/runs'
import { generateWithin, isKnownFree, Spending } from '../src/main/spending'
import { Store } from '../src/main/store'

let root: string
/** Every record made in a test, so saving can finish before the folder goes. */
let opened: Spending[] = []
const open = (now?: () => Date): Spending => {
  const spending = new Spending(root, now)
  opened.push(spending)
  return spending
}
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'tributary-spending-')) })
afterEach(async () => {
  await Promise.all(opened.map((spending) => spending.finishSaving()))
  opened = []
  await rm(root, { recursive: true })
})

const even = { coding: 3, reasoning: 3, math: 3, writing: 3, knowledge: 3, quick: 3 }
const connection = (kind: ProviderKind): Connection => ({ id: kind, kind, label: kind, baseURL: '' })
const member = (kind: ProviderKind, model: string): Member => ({
  id: `${kind}/${model}`, connectionId: kind, model, name: model, color: '#000', maxOutput: null, strengths: even
})
const million = { input: 1_000_000, output: 1_000_000 }

describe('prices', () => {
  it('are found by provider, with or without a date in the name', () => {
    // Checked by hand against Anthropic's own list.
    expect(priceOf('anthropic', 'claude-opus-5-6')).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, long: null })
    expect(priceOf('anthropic', 'claude-haiku-4-5-20251001')).toMatchObject({ input: 1, output: 5 })
    expect(priceOf('opencode', 'anthropic/claude-opus-5-6')).toEqual(priceOf('anthropic', 'claude-opus-5-6'))
    expect(isFree(priceOf('opencode', 'opencode/big-pickle'))).toBe(true)
  })
  it('are unknown rather than free when there’s no record of one', () => {
    for (const [kind, model] of [['anthropic', 'made-up'], ['custom', 'qwen3'], ['agent', 'default'], ['opencode', 'toString/x'], ['openai', 'constructor'], ['ollama', 'gpt-oss:120b-cloud']] as const) {
      expect(priceOf(kind, model), model).toBeNull()
    }
    expect(isFree(null)).toBe(false)
    expect(isFree(priceOf('ollama', 'qwen3:1.7b'))).toBe(true)
  })
  it('are left out for paid models in Kilo, which doesn’t say all it used', () => {
    expect(priceOf('kilo', 'anthropic/claude-opus-5-6')).toBeNull()
    expect(isFree(priceOf('kilo', 'kilo/kilo-auto/free'))).toBe(true)
  })
  it('add up, with cached input and long prompts at their own rates', () => {
    const opus = priceOf('anthropic', 'claude-opus-5-6')!
    expect(costOf(opus, million)).toBe(24)
    // Anthropic's own worked example: 50,000 in, of which 40,000 cached, and 15,000 out.
    expect(costOf(opus, { input: 50_000, output: 15_000, cacheRead: 40_000 })).toBeCloseTo(0.348)
    const haiku = priceOf('anthropic', 'claude-haiku-5-5')!
    expect(costOf(haiku, { input: 100_000, output: 0 })).toBeCloseTo(0.01)
    expect(costOf(haiku, { input: 200_000, output: 0 })).toBeCloseTo(0.1)
  })
  it('read naturally', () => {
    expect([0, 0.004, 0.01, 12.3].map(formatCost)).toEqual(['$0.00', 'under $0.01', '$0.01', '$12.30'])
  })
})

describe('the monthly record', () => {
  const opus = member('anthropic', 'claude-opus-5-6')

  it('survives a restart, and starts over each month', async () => {
    let today = new Date(2026, 11, 31, 23, 59)
    const spending = open(() => today)
    await spending.load()
    for (let i = 0; i < 20; i++) spending.add(opus, 'Anthropic', { input: 10, output: 1 }, 0.5)
    spending.add(member('custom', 'x'), 'Other', { input: 1, output: 1 }, null)
    await spending.finishSaving()

    const again = open(() => today)
    await again.load()
    expect(again.summary()).toMatchObject({ month: '2026-12', total: 10, entries: [{ name: 'claude-opus-5-6', cost: 10, input: 200, output: 20, unpriced: 0 }, { cost: 0, unpriced: 1 }] })
    expect([again.hasReached(10), again.hasReached(10.01), again.hasReached(null)]).toEqual([true, false, false])
    today = new Date(2027, 0, 1)
    expect(again.summary()).toEqual({ month: '2027-01', total: 0, entries: [] })
  })
  it('sets an unreadable file aside', async () => {
    await writeFile(join(root, 'spending.json'), '{')
    const spending = open()
    await spending.load()
    expect(spending.summary().total).toBe(0)
    expect(await readFile(join(root, 'spending.json.unreadable'), 'utf8')).toBe('{')
  })
})

describe('counting and limiting requests', () => {
  const request = (extra: Partial<GenerateRequest> = {}): GenerateRequest => ({
    model: 'm', system: 'a'.repeat(400), messages: [{ role: 'user', content: 'b'.repeat(400) }], maxOutput: null, signal: new AbortController().signal, ...extra
  })
  const provider = (generate: (request: GenerateRequest) => Promise<void>): Provider => ({
    listModels: async () => [], generate: async (r) => { await generate(r); return { text: 'done', truncated: false } }
  })
  const run = (kind: ProviderKind, model: string, generate: (request: GenerateRequest) => Promise<void>, spending: Spending, limit: number | null = null, extra: Partial<GenerateRequest> = {}) =>
    generateWithin(provider(generate), connection(kind), member(kind, model), spending, () => limit, request(extra))

  it('stops between steps once the limit is reached, without losing what was finished', async () => {
    const spending = open()
    let steps = 0
    const work = async (r: GenerateRequest): Promise<void> => {
      for (let i = 0; i < 3; i++) { r.onStep!(); steps++; r.onUsage!(million) }
    }
    await expect(run('anthropic', 'claude-opus-5-6', work, spending, 30)).rejects.toMatchObject({ kind: 'limit', message: expect.stringContaining('$30.00') })
    expect(steps).toBe(2)
    expect(spending.summary().total).toBe(48)
    // The last step's answer is kept, even if that step is what reached the limit.
    await expect(run('anthropic', 'claude-opus-5-6', async (r) => { r.onStep!(); r.onUsage!(million) }, spending, 50)).resolves.toMatchObject({ text: 'done' })
    // Free models carry on, and ones with no known price don't.
    await expect(run('ollama', 'qwen3:1.7b', work, spending, 50)).resolves.toMatchObject({ text: 'done' })
    await expect(run('custom', 'x', work, spending, 50)).rejects.toMatchObject({ kind: 'limit' })
  })
  it('estimates what a stopped answer cost, but not one that was turned away', async () => {
    const spending = open()
    const seen: unknown[] = []
    const extra = { onUsage: (usage: unknown) => seen.push(usage) }
    await expect(run('anthropic', 'claude-opus-5-6', async (r) => { r.onStep!(); r.onText!('c'.repeat(400)); throw new Error('cut off') }, spending, null, extra)).rejects.toThrow('cut off')
    expect(seen).toEqual([{ input: 200, output: 100, cost: (200 * 4 + 100 * 20) / 1_000_000 }])
    await expect(run('anthropic', 'claude-opus-5-6', async (r) => { r.onStep!(); throw new Error('bad key') }, spending, null, extra)).rejects.toThrow('bad key')
    // A server that turns down the first form of a request, then takes the second.
    await run('anthropic', 'claude-opus-5-6', async (r) => { r.onStep!(); r.onStep!(); r.onUsage!({ input: 1, output: 1 }) }, spending, null, extra)
    expect(seen).toHaveLength(2)
  })
  it('uses the cost and model the provider reports', async () => {
    const spending = open()
    await run('openrouter', 'made-up', async (r) => { r.onStep!(); r.onUsage!({ ...million, cost: 0.25 }) }, spending)
    expect(spending.summary().total).toBe(0.25)
    await run('anthropic', 'claude-opus-5-6', async (r) => { r.onStep!(); r.onUsage!({ ...million, model: 'claude-haiku-4-5' }) }, spending)
    expect(spending.summary().total).toBe(6.25)
  })
  it('says when an agent’s cost isn’t known', async () => {
    const spending = open()
    await run('agent', 'default', async (r) => { r.onStep!() }, spending)
    await run('opencode', 'opencode/big-pickle', async (r) => { r.onStep!() }, spending)
    expect(spending.summary().entries.map(({ cost, unpriced }) => [cost, unpriced])).toEqual([[0, 1], [0, 0]])
    // Nothing to pay on a signed-in plan, but a model it has never heard of may not be free.
    const seen: unknown[] = []
    for (const model of ['anthropic/claude-opus-5-6', 'mine/made-up']) {
      await run('opencode', model, async (r) => { r.onStep!(); r.onUsage!({ ...million, cost: 0 }) }, spending, null, { onUsage: ({ cost }) => seen.push(cost) })
    }
    expect(seen).toEqual([0, null])
  })
  it('gives a message only to free AIs at the limit, or refuses it if there are none', async () => {
    const store = new Store(root)
    await store.load()
    const paid = member('anthropic', 'claude-opus-5-6')
    const local = member('ollama', 'qwen3:1.7b')
    const asked: string[] = []
    let finish = (): void => {}
    const finished = new Promise<void>((resolve) => { finish = resolve })
    const runs = new Runs(store, async (who, r) => { asked.push(who.id); r.onText?.('hi'); return { text: 'hi', truncated: false } }, () => {}, root, () => finish(), () => ({
      message: 'Limit reached.', isFree: (who) => isKnownFree(connection(who.connectionId as ProviderKind), who)
    }))
    await expect(runs.start(null, { prompt: 'x' }, { ...DEFAULT_SETTINGS, members: [paid] })).rejects.toThrow('Limit reached.')
    expect(await store.listConversations()).toEqual([])
    const { id } = await runs.start(null, { prompt: 'x' }, { ...DEFAULT_SETTINGS, members: [paid, local] })
    await finished
    const [turn] = (await store.getConversation(id)).turns
    expect(asked).toEqual([local.id])
    expect(turn!.tasks[0]!.reason).toBe('The only one on your team within your spending limit.')
    expect(turn!.notes[0]).toContain('Only your free AIs')
  })
})
