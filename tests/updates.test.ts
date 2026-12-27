import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportURL } from '@shared/brand'
import { findUpdate } from '../src/main/updates'

afterEach(() => vi.unstubAllGlobals())

const reply = (body: unknown, status = 200): void => {
  vi.stubGlobal('fetch', async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
}

describe('looking for a new version', () => {
  it('compares versions as numbers', async () => {
    for (const [tag, current, isNew] of [
      ['v0.2.0', '0.1.0', true], ['v0.10.0', '0.9.9', true], ['v1.0.0', '0.99.99', true], ['v0.1.1', '0.1.0', true],
      ['v0.1.0', '0.1.0', false], ['v0.1.9', '0.2.0', false], ['v0.9.9', '0.10.0', false]
    ] as const) {
      reply({ tag_name: tag })
      expect((await findUpdate(current)) !== null, `${tag} from ${current}`).toBe(isNew)
    }
  })
  it('only ever links to this project’s own page', async () => {
    reply({ tag_name: 'v2.0.0', html_url: 'https://example.com/bad' })
    expect(await findUpdate('0.1.0')).toEqual({ version: '2.0.0', url: 'https://github.com/nimblebrisk/tributary/releases/tag/v2.0.0' })
    reply({ tag_name: 'v2.0.0/../../../../evil' })
    expect(await findUpdate('0.1.0')).toBeNull()
  })
  it('stays quiet when there’s no release, no internet, or a strange reply', async () => {
    for (const [body, status] of [[{ message: 'Not Found' }, 404], ['<html>', 200], [{}, 200], [{ tag_name: 'nightly' }, 200]] as const) {
      reply(body, status)
      expect(await findUpdate('0.1.0')).toBeNull()
    }
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    expect(await findUpdate('0.1.0')).toBeNull()
  })
})

it('fills in only the version and system in a problem report', () => {
  const url = new URL(reportURL('0.1.0', 'linux 7, x64'))
  expect(url.origin + url.pathname).toBe('https://github.com/nimblebrisk/tributary/issues/new')
  expect(url.searchParams.get('body')).toContain('Version: 0.1.0\nSystem: linux 7, x64')
})
