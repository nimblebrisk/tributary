import { lineOf, plainName } from './model-name'
import results from './model-ratings.json'
import { isAgent } from './providers'
import type { ProviderKind, Strengths } from './types'

/**
 * Where a rating comes from: the model's own test results, those of the version before it, or
 * a guess from its name.
 */
export type Basis = 'tested' | 'earlier' | 'guess'
export interface Suggestion { strengths: Strengths; basis: Basis }

/** One digit for each of `results.order`. Made by scripts/update-ratings.mjs. */
const RATINGS = new Map(Object.entries<string>(results.ratings))
export const RESULTS_DATE = results.published

const TESTED = [...RATINGS.keys()].map((name) => ({ name, ...lineOf(name) }))

/** Starting ratings for a new team member. Users adjust them. */
export function suggest(kind: ProviderKind, model: string): Suggestion {
  const { strengths, basis } = suggestFor(model)
  if (!isAgent(kind)) return { strengths, basis }
  // Agents are made for coding, and take a while to start.
  return { basis, strengths: { ...strengths, coding: basis === 'guess' && strengths.coding === 3 ? 4 : strengths.coding, quick: 1 } }
}

function suggestFor(model: string): Suggestion {
  const size = sizeOf(model)
  const quick = size !== null && size < 5 ? 4 : isSmall(model, size) ? 5 : 2
  // Ollama's "latest" is usually a small version of the model that was tested.
  const name = model.endsWith(':latest') ? '' : plainName(model)
  const own = RATINGS.get(name) ?? RATINGS.get(name.replace(/-fast$/, ''))
  if (own) return { basis: 'tested', strengths: read(own, quick) }
  const before = previousVersion(name)
  if (before) return { basis: 'earlier', strengths: read(before, quick) }
  return { basis: 'guess', strengths: { ...guess(model, size), quick } }
}

function read(digits: string, quick: number): Strengths {
  const rating = (skill: string): number => Number(digits[results.order.indexOf(skill)])
  return {
    coding: rating('coding'), reasoning: rating('reasoning'), math: rating('math'), writing: rating('writing'), knowledge: rating('knowledge'), quick
  }
}

/** The newest tested version older than this one. A newer one could be better than this model is. */
function previousVersion(name: string): string | undefined {
  const { line, version } = lineOf(name)
  const older = TESTED.filter((other) => other.line === line && compare(other.version, version) < 0)
  const best = older.toSorted((a, b) => compare(b.version, a.version))[0]
  return best && RATINGS.get(best.name)
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0)
    if (difference) return difference
  }
  return 0
}

/** Billions of parameters, if the name says: 1.7 for "qwen3:1.7b", and 30 for "qwen3:30b-a3b". */
function sizeOf(model: string): number | null {
  const size = /(?:^|[^0-9.a-z])e?(\d+(?:\.\d+)?)b\b/i.exec(model)
  return size && Number(size[1])
}

function isSmall(model: string, size: number | null): boolean {
  if (size !== null) return size < 20
  return /haiku|(?<!ge)mini|nano|lite|flash|luna|small|tiny|instant|:latest$/i.test(model)
}

/** What's typical for tested models with names like this. Below 3, a model isn't asked to check others' work. */
function guess(model: string, size: number | null): Omit<Strengths, 'quick'> {
  const level = size === null ? (model.endsWith(':latest') ? 2 : 3) : size < 5 ? 1 : size < 20 ? 2 : 3
  const coder = /code|codestral|devstral/.test(plainName(model)) // Without the provider, which may be "opencode".
  const large = size === null && !isSmall(model, size)
  return {
    coding: coder || large ? level + 1 : level,
    reasoning: level, math: level, knowledge: level,
    writing: large && !coder ? level : Math.max(level - 1, 1)
  }
}
