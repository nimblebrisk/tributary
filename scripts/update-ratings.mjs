// Works out how good each model is at each kind of work, from public results, and saves it in
// src/shared/model-ratings.json. Run it with: node scripts/update-ratings.mjs
//
// Two sources, both CC BY 4.0:
//   Arena (arena.ai): which of two anonymous answers people prefer.
//   Epoch AI (epoch.ai/benchmarks): tests with right and wrong answers.
import { writeFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { plainName } from '../src/shared/model-name.ts'

/** Points behind the best, for a rating of 5, 4, 3 and 2. Being 30 behind means losing 54% of the time, and 150 behind 70%. */
const BANDS = [30, 75, 150, 250]
const MIN_SHARED = 20

let published = ''

async function arena(config, category) {
  const best = new Map()
  for (let offset = 0, total = 1; offset < total; offset += 100) {
    const query = new URLSearchParams({
      dataset: 'lmarena-ai/leaderboard-dataset', config, split: 'latest', where: `"category"='${category}'`, offset: String(offset), length: '100'
    })
    const page = await (await get(`https://datasets-server.huggingface.co/filter?${query}`)).json()
    total = page.num_rows_total
    for (const { row } of page.rows) {
      keepBest(best, row.model_name, row.rating ?? row.index_score)
      if (row.leaderboard_publish_date > published) published = row.leaderboard_publish_date
    }
  }
  return best
}

let archive
async function epoch(table, column = 'mean_score') {
  archive ??= get('https://epoch.ai/data/benchmark_data.zip').then(async (r) => unzip(Buffer.from(await r.arrayBuffer())))
  const [header, ...rows] = parseCSV((await archive).get(`${table}.csv`))
  const best = new Map()
  for (const row of rows) keepBest(best, row[header.indexOf('Model version')], Number.parseFloat(row[header.indexOf(column)]))
  return best
}

async function get(url, tries = 4) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (response.ok) return response
  if (tries <= 1) throw new Error(`${response.status} from ${url}`)
  await new Promise((done) => setTimeout(done, 3000))
  return get(url, tries - 1)
}

/** Models are listed once per effort level. Keep the best. */
function keepBest(best, model, score) {
  const name = plainName(model ?? '')
  if (name && Number.isFinite(score)) best.set(name, Math.max(score, best.get(name) ?? -Infinity))
}

/** Converts a score to another scale by rank: the median of the models on both lists maps to the median, and so on. */
function converter(from, to) {
  const shared = [...from.keys()].filter((name) => to.has(name))
  if (shared.length < MIN_SHARED) throw new Error(`Only ${shared.length} models in common`)
  const sorted = (scores) => shared.map((name) => scores.get(name)).sort((a, b) => a - b)
  const xs = sorted(from), ys = sorted(to)
  return (score) => {
    const rank = (xs.filter((x) => x < score).length + xs.filter((x) => x <= score).length - 1) / 2
    const place = Math.min(Math.max(rank, 0), ys.length - 1)
    const low = Math.floor(place)
    return ys[low] + (ys[Math.ceil(place)] - ys[low]) * (place - low)
  }
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length

function behindBest(lists) {
  const [base, ...others] = lists
  const scales = [(score) => score, ...others.map((list) => converter(list, base))]
  const scores = new Map()
  for (const name of new Set(lists.flatMap((list) => [...list.keys()]))) {
    scores.set(name, mean(lists.flatMap((list, i) => (list.has(name) ? [scales[i](list.get(name))] : []))))
  }
  const best = mean([...scores.values()].sort((a, b) => b - a).slice(0, 5))
  return new Map([...scores].map(([name, score]) => [name, best - score]))
}

/** Enough of the zip format for this one file. */
function unzip(zip) {
  const files = new Map()
  let at = zip.readUInt32LE(zip.lastIndexOf('PK\x05\x06', undefined, 'latin1') + 16)
  while (zip.readUInt32LE(at) === 0x02014b50) {
    const [nameLength, extra, comment] = [28, 30, 32].map((i) => zip.readUInt16LE(at + i))
    const start = zip.readUInt32LE(at + 42)
    const body = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28)
    const data = zip.subarray(body, body + zip.readUInt32LE(at + 20))
    files.set(zip.toString('utf8', at + 46, at + 46 + nameLength), (zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data).toString('utf8'))
    at += 46 + nameLength + extra + comment
  }
  return files
}

function parseCSV(text) {
  const rows = [[]]
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push(quoted?.replaceAll('""', '"') ?? plain)
    if (end !== ',') rows.push([])
  }
  return rows.filter((row) => row.length > 1)
}

/** For each skill, what to average. The first covers the most models, and the rest are converted to its scale. */
const SKILLS = {
  coding: [arena('text_style_control', 'coding'), arena('webdev', 'overall'), arena('agent_capability', 'code'), epoch('scicode_external', 'Score')],
  reasoning: [arena('text_style_control', 'hard_prompts'), arena('text_style_control', 'expert'), epoch('gpqa_diamond')],
  math: [arena('text_style_control', 'math'), epoch('otis_mock_aime_2024_2025'), epoch('frontiermath_tiers_1_3_v2')],
  writing: [arena('text_style_control', 'creative_writing'), arena('text_style_control', 'industry_writing_and_literature_and_language')],
  knowledge: [arena('text_style_control', 'overall'), arena('text_factuality', 'overall'), epoch('simpleqa_verified')]
}

const gaps = Object.fromEntries(await Promise.all(Object.entries(SKILLS).map(async ([skill, lists]) => [skill, behindBest(await Promise.all(lists))])))
const names = Object.keys(gaps)
const ratings = {}
for (const model of [...new Set(names.flatMap((skill) => [...gaps[skill].keys()]))].sort()) {
  const known = names.flatMap((skill) => gaps[skill].get(model) ?? [])
  if (known.length < 3) continue
  // Where a kind of work has no result, use the model's average.
  const behind = names.map((skill) => gaps[skill].get(model) ?? mean(known))
  if (process.env.SHOW_POINTS) console.log(model, behind.map(Math.round).join(' '))
  ratings[model] = behind.map((points) => 5 - BANDS.filter((band) => points > band).length).join('')
}
writeFileSync(new URL('../src/shared/model-ratings.json', import.meta.url), `${JSON.stringify({ published, order: names, ratings }, null, 1)}\n`)
console.log(`${Object.keys(ratings).length} models, from results published ${published}`)
