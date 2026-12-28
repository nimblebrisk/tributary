// Has a team of stand-in AIs go wrong in the ways real ones did, and checks that the app copes: a lead that never
// answers, an answer that's stopped, a picture only one of them can see, and a short window used by touch.
// It waits out the real time limits, so it takes a few minutes. Only for test machines.
// Usage: node scripts/check-teamwork.mjs <program> <start of the pictures' names> [arguments for the program]
// QUIET_HOST must be a name with a dot that leads to this computer. Nobody waits for real local servers to hurry up.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { dropPicture, until, wait, withApp } from './open-app.mjs'

const [program, name, ...extra] = process.argv.slice(2)
const host = process.env.QUIET_HOST
assert(host?.includes('.'), 'Set QUIET_HOST first.')

const asked = []
const server = createServer((request, response) => {
  let body = ''
  request.on('data', (piece) => { body += piece }).on('end', () => {
    if (request.url.endsWith('/models')) return response.setHeader('content-type', 'application/json').end('{"object":"list","data":[{"id":"silent"},{"id":"helper"}]}')
    const { model, messages, response_format: format } = JSON.parse(body)
    const stage = format ? 'plan' : messages[0].content.includes('final answer') ? 'combine' : 'work'
    asked.push({ model, stage, body })
    if (model === 'silent') return // Accepts the request, then nothing.
    const text = stage === 'plan'
      ? JSON.stringify({ tasks: ['Sums', 'Poster'].map((title) => ({ id: title, title, skill: 'writing', instructions: title, dependsOn: [] })) })
      : stage === 'combine' ? 'All together now.' : 'Part done.'
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const say = (content, finish = null) => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish }] })}\n\n`)
    // The latest message, not the conversation, says whether to get stuck.
    if (stage === 'combine' && JSON.stringify(messages.at(-1)).includes('GETSTUCK')) return say('Only half of')
    say(text, 'stop')
    response.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

await withApp(program, extra, async ({ send, run, click, ask, call, picture }) => {
  const count = (selector) => run(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
  const text = (selector) => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText).join(' / ')`)

  const { connectionId } = await call('connect', { kind: 'custom', label: 'Stand-in', baseURL: `http://${host}:${server.address().port}/v1`, apiKey: '' })
  const settings = await call('setModels', connectionId, [{ id: 'silent', name: 'Silent', maxOutput: null, images: false }, { id: 'helper', name: 'Helper', maxOutput: null, images: true }])
  await call('setLead', settings.members.find(({ model }) => model === 'silent').id)
  await run('location.reload()').catch(() => {})
  await wait(2000)

  const start = Date.now()
  await ask('Plan a bake sale')
  await until('the timer', async () => /Silent is deciding.*\d+ s/.test(await text('.status.working')), 40)
  await picture(`${name}-waiting.png`)
  await until('the answer', () => count('.turn-end'), 150)
  const took = Math.round((Date.now() - start) / 1000)
  assert.equal(await text('.answer'), 'All together now.')
  assert.match(await text('.turn .status'), /Helper split this up, because Silent couldn.t.*took too long/)
  assert.deepEqual(asked.map(({ model, stage }) => `${model} ${stage}`), ['silent plan', 'helper plan', 'helper work', 'helper work', 'helper combine'])
  console.log(`The lead never answered. After ${took} s the other AI had split up the work, done it and combined it.`)
  await picture(`${name}-recovered.png`)

  await ask('GETSTUCK please')
  await until('half an answer', async () => (await text('.answer')).includes('Only half of'))
  await click('Stop')
  await until('it to stop', () => run(`Boolean(document.querySelector('.send[aria-label=Send]'))`))
  asked.length = 0
  await ask('Carry on')
  await until('the next answer', async () => await count('.turn') === 3 && await count('.turn-end') >= 3)
  assert(asked[0].body.includes('Only half of') && asked[0].body.includes('stopped this answer'), 'The stopped answer was forgotten.')
  console.log('A stopped answer was remembered.')

  await click('New conversation')
  await until('an empty page', async () => await count('.turn') === 0)
  asked.length = 0
  await dropPicture(run)
  await until('the picture', () => count('.composer .attachment.picture'))
  await ask('What is this?')
  await until('an answer about the picture', () => count('.turn-end'))
  assert(asked.some(({ body }) => body.includes('data:image/')), 'Nobody was shown the picture.')
  assert(asked.every(({ model, body }) => model === 'helper' || !body.includes('data:image/')), 'The picture went to an AI that can’t see it.')
  console.log('The picture went to the AI that can see it.')

  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 420, deviceScaleFactor: 1, mobile: false })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await run(`document.querySelector('.team-button').click()`)
  await click('Strengths')
  await wait(1200)
  const look = () => run(`(() => { const body = document.querySelector('.team-body'), slider = document.querySelector('.strengths input'), at = slider.getBoundingClientRect()
    return { bottom: document.querySelector('.team').getBoundingClientRect().bottom, scrolled: body.scrollTop, rating: slider.value, height: at.height, x: at.left + at.width * 0.2, y: at.top + at.height / 2 } })()`)
  const before = await look()
  assert(before.bottom <= 420, 'The panel runs off the window.')
  assert(before.height >= 44, 'The sliders are too small for a finger.')
  const touch = (type, y) => send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: before.x, y }] })
  await touch('touchStart', before.y)
  for (let step = 1; step <= 12; step++) { await touch('touchMove', before.y - 10 * step); await wait(16) }
  await touch('touchEnd')
  await wait(800)
  const after = await look()
  assert(after.scrolled > 40, 'Swiping didn’t scroll.')
  assert.equal(after.rating, before.rating, 'Scrolling changed a rating.')
  console.log('In a short window, a finger can scroll the team panel without changing a rating.')
  await picture(`${name}-short-window.png`)
})
