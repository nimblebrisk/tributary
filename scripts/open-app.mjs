// Opens a finished copy of the app with an empty profile and works its window, for the check scripts.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export async function until(what, check, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(200)) {
    const found = await check()
    if (found) return found
  }
  throw new Error(`Timed out waiting for ${what}.`)
}

/** Drops a picture of a red circle on the window. */
export const dropPicture = (run) => run(`(async () => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 400 }), pen = canvas.getContext('2d')
  pen.fillStyle = 'white'; pen.fillRect(0, 0, 400, 400)
  pen.fillStyle = 'red'; pen.beginPath(); pen.arc(200, 200, 130, 0, 7); pen.fill()
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(new File([await new Promise((done) => canvas.toBlob(done))], 'shape.png', { type: 'image/png' }))
  window.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
})()`)

/** Opens the app, passes `check` the ways to use it, closes it and leaves with 0, or 1 if anything went wrong. */
export async function withApp(program, args, check) {
  const profile = mkdtempSync(join(tmpdir(), 'tributary-check-'))
  const app = spawn(program, [...args, `--user-data-dir=${profile}`, '--remote-debugging-port=0'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let ended = null
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (piece) => { output += piece })
  app.on('error', (error) => { ended = error.message })
  app.on('exit', (code, signal) => { ended ??= `code ${code ?? signal}` })

  let problem = null
  let picture = async () => {}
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
      const button = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(text)} || b.ariaLabel === ${JSON.stringify(text)})
      button?.click()
      return Boolean(button)
    })()`), 20)
    /** Types a message and sends it. */
    const ask = async (text) => {
      await until('the message box', () => run(`(() => { const box = document.querySelector('.composer textarea'); box?.focus(); return Boolean(box) })()`))
      await send('Input.insertText', { text })
      await until('the send button', () => run(`(() => { const send = document.querySelector('.composer .send[aria-label=Send]:not(:disabled)'); send?.click(); return Boolean(send) })()`))
    }
    /** Calls something the window can ask of the app, such as connect. */
    const call = async (name, ...input) => {
      const reply = await run(`Promise.race([window.app.${name}(...${JSON.stringify(input)}), new Promise((r) => setTimeout(r, 15000, { ok: false, error: '${name} took too long.' }))])`)
      if (!reply.ok) throw new Error(reply.error)
      return reply.value
    }
    picture = async (file) => writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

    const { platform, version } = await until('the app to be ready', () => run('window.app?.getState().then((r) => r.value)'))
    console.log(`Opened version ${version} on ${platform}.`)
    await check({ send, run, click, ask, call, picture, profile })

    // Closing the window the normal way also shows that quitting works.
    if (platform === 'darwin') app.kill()
    else void run('window.close()').catch(() => {}) // It may be gone before it can reply.
    await until('the app to close', () => ended, 20)
    if (platform !== 'darwin' && ended !== 'code 0') throw new Error(`The app closed badly: ${ended}.`)
    console.log('It closed properly.')
  } catch (error) {
    problem = error
    if (!ended) await Promise.race([picture('problem.png').catch(() => {}), wait(5000)])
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
}
