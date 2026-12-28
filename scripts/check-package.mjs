// Opens a finished copy of the app with an empty profile and has the demo team answer a question, to
// make sure it works once packaged. Saves a picture of the window, so someone can also look at it.
// Usage: node scripts/check-package.mjs <program> <picture.png> [arguments for the program]
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [program, picture, ...extra] = process.argv.slice(2)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what, check, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(200)) {
    const found = await check()
    if (found) return found
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

const profile = mkdtempSync(join(tmpdir(), 'tributary-check-'))
const app = spawn(program, [...extra, `--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: ['ignore', 'pipe', 'pipe'] })
let output = ''
let ended = null
for (const stream of [app.stdout, app.stderr]) stream.on('data', (piece) => { output += piece })
app.on('error', (error) => { ended = error.message })
app.on('exit', (code, signal) => { ended ??= `code ${code ?? signal}` })

let problem = null
try {
  const portFile = join(profile, 'DevToolsActivePort')
  const port = await until('the app to start', () => {
    if (ended) throw new Error(`The app closed: ${ended}.`)
    try {
      return readFileSync(portFile, 'utf8').split('\n')[0]
    } catch (error) {
      // Not there yet, or Windows has it locked while the app is still writing it.
      if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)) return null
      throw error
    }
  })
  const page = await until('the window', async () =>
    (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(({ type, url }) => type === 'page' && url.startsWith('file:')))
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Couldn’t reach the window.')) })
  const waiting = new Map()
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data)
    waiting.get(id)?.(error ? Promise.reject(new Error(error.message)) : result)
  }
  let last = 0
  const send = (method, params) => new Promise((resolve) => { waiting.set(++last, resolve); socket.send(JSON.stringify({ id: last, method, params })) })
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const click = (text) => until(`“${text}”`, () => run(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(text)})
    button?.click()
    return Boolean(button)
  })()`), 20)

  const { platform, version } = await until('the app to be ready', () => run('window.app?.getState().then((r) => r.value)'))
  console.log(`Opened version ${version} on ${platform}.`)
  // Test machines often ask for plain, still windows. Say so, then show the app as most people see it.
  const asked = await run(`['prefers-reduced-transparency', 'prefers-reduced-motion'].filter((name) => matchMedia('(' + name + ': reduce)').matches).join(', ')`)
  console.log(`This system asks for: ${asked || 'nothing special'}.`)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }] })
  await click('Try the demo')
  await until('the message box', () => run(`(() => { const box = document.querySelector('.composer textarea'); box?.focus(); return Boolean(box) })()`))
  await send('Input.insertText', { text: 'Explain and code a small example' })
  await until('the send button', () => run(`(() => { const send = document.querySelector('.composer button[type=submit]:not(:disabled), .composer button[aria-label^=Send]:not(:disabled)'); send?.click(); return Boolean(send) })()`))
  await until('an answer', () => run(`Boolean(document.querySelector('.turn-end'))`))
  console.log('The demo team answered.')
  // Saves a made-up key. Only on test machines, because on someone's own Mac the system may stop to ask them.
  if (process.env.CI) {
    const server = createServer((_, response) => response.setHeader('content-type', 'application/json').end('{"object":"list","data":[{"id":"m","object":"model"}]}'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const input = { kind: 'custom', label: 'Test', baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'made-up' }
    const reply = await run(`Promise.race([window.app.connect(${JSON.stringify(input)}), new Promise((r) => setTimeout(r, 15000, { ok: false, error: 'Saving a key took too long.' }))])`)
    server.close()
    if (!reply.ok) throw new Error(reply.error)
    const saved = existsSync(join(profile, 'keys.json')) ? readFileSync(join(profile, 'keys.json'), 'utf8') : ''
    if (reply.value.keyIsSaved && !saved) throw new Error('The key wasn’t saved.')
    if (saved.includes('made-up') || saved.includes(Buffer.from('made-up').toString('base64'))) throw new Error('The key was saved without encryption.')
    console.log(`Keys ${reply.value.keyIsSaved ? 'are encrypted and saved' : 'last until the app closes'}.`)
  }
  await wait(1000)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(picture, Buffer.from(data, 'base64'))
  // Closing the window the normal way also shows that quitting works.
  if (platform === 'darwin') app.kill()
  else void run('window.close()').catch(() => {}) // It may be gone before it can reply.
  await until('the app to close', () => ended, 20)
  if (platform !== 'darwin' && ended !== 'code 0') throw new Error(`The app closed badly: ${ended}.`)
  console.log('It closed properly.')
} catch (error) {
  problem = error
} finally {
  if (!ended) app.kill()
  await until('the app to close', () => ended, 10).catch(() => app.kill('SIGKILL'))
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
if (problem) {
  console.error(`${problem.message}\n\nWhat the app printed:\n${output.slice(-4000)}`)
  process.exit(1)
}
process.exit(0)
