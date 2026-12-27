import list from './model-prices.json'
import { runsLocally } from './providers'
import type { ProviderKind } from './types'

/** Dollars per million tokens. */
interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface Price extends Rates {
  /** Some models charge more for every token of a request with a longer prompt than this. */
  long: (Rates & { over: number }) | null
}

export interface TokenCount {
  /** Everything sent, including what was read from or written to a cache. */
  input: number
  output: number
  cacheRead?: number | undefined
  cacheWrite?: number | undefined
}

/** Made by scripts/update-prices.mjs. */
const PRICES: Record<string, Record<string, number[]>> = list.prices
export const PRICES_DATE = list.updated

const FREE: Price = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, long: null }

/** What a model costs, or null if that isn't known or can't be worked out. */
export function priceOf(kind: ProviderKind, model: string): Price | null {
  if (kind === 'demo' || runsLocally(kind, model)) return FREE
  // Agents name the provider first, as in "opencode/big-pickle".
  const [, provider = '', name = ''] = kind === 'opencode' || kind === 'kilo' ? (/^([^/]+)\/(.+)$/.exec(model) ?? []) : ['', kind, model]
  const known = Object.hasOwn(PRICES, provider) ? PRICES[provider]! : {}
  const id = [name, name.replace(/-(\d{8}|\d{4}-\d\d-\d\d)$/, '')].find((candidate) => Object.hasOwn(known, candidate))
  const price = id === undefined ? null : read(known[id]!)
  // Kilo only says what its last step used, so what a paid model cost can't be worked out.
  return kind === 'kilo' && !isFree(price) ? null : price
}

function read(row: number[]): Price {
  const rates = (at: number): Rates => ({ input: row[at]!, output: row[at + 1]!, cacheRead: row[at + 2]!, cacheWrite: row[at + 3]! })
  return { ...rates(0), long: row.length > 4 ? { over: row[4]!, ...rates(5) } : null }
}

export const isFree = (price: Price | null): boolean => price !== null && price.input === 0 && price.output === 0

/** Dollars for one request. */
export function costOf(price: Price, { input, output, cacheRead = 0, cacheWrite = 0 }: TokenCount): number {
  const rates = price.long && input > price.long.over ? price.long : price
  const fresh = Math.max(0, input - cacheRead - cacheWrite)
  return (fresh * rates.input + cacheRead * rates.cacheRead + cacheWrite * rates.cacheWrite + output * rates.output) / 1_000_000
}

/** Dollars, for reading: "$12.30", "$0.04", "under $0.01". */
export function formatCost(dollars: number): string {
  if (dollars === 0) return '$0.00'
  return dollars < 0.01 ? 'under $0.01' : `$${dollars.toFixed(2)}`
}
