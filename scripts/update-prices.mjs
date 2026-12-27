// Saves what each model costs in src/shared/model-prices.json. Run it with: node scripts/update-prices.mjs
// The prices come from models.dev, an open list kept by the makers of opencode (MIT licence).
import { writeFileSync } from 'node:fs'

const PROVIDERS = ['anthropic', 'openai', 'google', 'openrouter', 'opencode', 'kilo']

const response = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(60_000) })
if (!response.ok) throw new Error(`${response.status} from models.dev`)
const all = await response.json()

/** Dollars per million tokens: input, output, input read from a cache, input written to one. */
function row({ input, output, cache_read, cache_write }) {
  if (![input, output].every((price) => Number.isFinite(price) && price >= 0)) return null
  return [input, output, cache_read ?? input, cache_write ?? input]
}

const prices = {}
for (const provider of PROVIDERS) {
  const models = Object.entries(all[provider]?.models ?? {}).flatMap(([id, { cost }]) => {
    const usual = cost && row(cost)
    if (!usual) return []
    // Some models cost more when the prompt is long. After the usual prices come the length and the higher ones.
    // For the few with several lengths, go straight to the highest, so the estimate isn't too low.
    const tiers = (cost.tiers ?? []).filter((tier) => tier.tier?.type === 'context').sort((a, b) => a.tier.size - b.tier.size)
    return [[id, tiers.length > 0 ? [...usual, tiers[0].tier.size, ...row(tiers.at(-1))] : usual]]
  })
  if (models.length < 10) throw new Error(`Only ${models.length} prices for ${provider}`)
  prices[provider] = Object.fromEntries(models.sort(([a], [b]) => (a < b ? -1 : 1)))
  console.log(provider, models.length)
}

const lines = Object.entries(prices).map(([provider, models]) =>
  `    ${JSON.stringify(provider)}: {\n${Object.entries(models).map(([id, price]) => `      ${JSON.stringify(id)}: ${JSON.stringify(price)}`).join(',\n')}\n    }`)
const updated = new Date().toISOString().slice(0, 10)
writeFileSync(new URL('../src/shared/model-prices.json', import.meta.url), `{\n  "updated": "${updated}",\n  "prices": {\n${lines.join(',\n')}\n  }\n}\n`)
