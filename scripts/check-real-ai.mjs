// Has real AIs, run on this computer by Ollama, split up a request and combine it, then describe a picture.
// Usage: node scripts/check-real-ai.mjs <program> <start of the pictures' names> [arguments for the program]
// SEES must be an installed model that can see pictures, and HELPS another one.
import assert from 'node:assert/strict'
import { dropPicture, until, wait, withApp } from './open-app.mjs'

const [program, name, ...extra] = process.argv.slice(2)
const { SEES, HELPS } = process.env

await withApp(program, extra, async ({ run, click, ask, call, picture }) => {
  const count = (selector) => run(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
  const text = (selector) => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText).join(' / ')`)
  const { connectionId } = await call('connect', { kind: 'ollama', label: 'Ollama', baseURL: 'http://localhost:11434', apiKey: '' })
  const models = (await call('listModels', connectionId)).filter(({ id }) => [SEES, HELPS].includes(id))
  assert.equal(models.length, 2, 'Both models must be installed.')
  const settings = await call('setModels', connectionId, models)
  await call('setLead', settings.members.find(({ model }) => model === SEES).id)
  await run('location.reload()').catch(() => {})
  await wait(2000)

  const answer = async (question, minutes) => {
    const start = Date.now()
    await ask(question)
    await until('the answer', () => count('.turn-end'), minutes * 60)
    console.log(`\n> ${question}\n${await text('.turn .status')}\n${await text('.answer')}\n(${Math.round((Date.now() - start) / 1000)} s)`)
    return text('.answer')
  }
  const combined = await answer('Two separate jobs. First, write a two-line poem about rain. Second, list three things to pack for a picnic.', 12)
  await picture(`${name}-combined.png`)
  assert(await count('.card') >= 2, 'It wasn’t split up.')
  assert(combined.length > 60, 'There is hardly an answer.')

  await click('New conversation')
  await until('an empty page', async () => await count('.turn') === 0)
  await dropPicture(run)
  await until('the picture', () => count('.composer .attachment.picture'))
  const seen = await answer('In one sentence, what shape is in this picture, and what colour is it?', 12)
  await picture(`${name}-picture.png`)
  assert.match(seen, /red/i)
  assert.match(seen, /circle|circular|round|disc|disk|dot|ball/i)
})
