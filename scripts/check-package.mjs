// Opens a finished copy of the app with an empty profile and has the demo team answer a question, to
// make sure it works once packaged. Saves a picture of the window, so someone can also look at it.
// Usage: node scripts/check-package.mjs <program> <picture.png> [arguments for the program]
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { until, wait, withApp } from './open-app.mjs'

const [program, file, ...extra] = process.argv.slice(2)
await withApp(program, extra, async ({ send, run, click, ask, call, picture, profile }) => {
  // Test machines often ask for plain, still windows. Say so, then show the app as most people see it.
  const asked = await run(`['prefers-reduced-transparency', 'prefers-reduced-motion'].filter((name) => matchMedia('(' + name + ': reduce)').matches).join(', ')`)
  console.log(`This system asks for: ${asked || 'nothing special'}.`)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }] })
  await click('Try the demo')
  await ask('Explain and code a small example')
  await until('an answer', () => run(`Boolean(document.querySelector('.turn-end'))`))
  console.log('The demo team answered.')
  // Saves a made-up key. Only on test machines, because on someone's own Mac the system may stop to ask them.
  if (process.env.CI) {
    const server = createServer((_, response) => response.setHeader('content-type', 'application/json').end('{"object":"list","data":[{"id":"m","object":"model"}]}'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { keyIsSaved } = await call('connect', { kind: 'custom', label: 'Test', baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'made-up' })
    server.close()
    const saved = existsSync(join(profile, 'keys.json')) ? readFileSync(join(profile, 'keys.json'), 'utf8') : ''
    if (keyIsSaved && !saved) throw new Error('The key wasn’t saved.')
    if (saved.includes('made-up') || saved.includes(Buffer.from('made-up').toString('base64'))) throw new Error('The key was saved without encryption.')
    console.log(`Keys ${keyIsSaved ? 'are encrypted and saved' : 'last until the app closes'}.`)
  }
  await wait(1000)
  await picture(file)
})
