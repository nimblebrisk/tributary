import { expect, it } from 'vitest'
import { zoomAfter } from '../src/main/zoom'

const press = (key: string, held: object = { control: true }) => ({ type: 'keyDown' as const, key, control: false, meta: false, alt: false, ...held })

it('zooms in with or without Shift, and out again', () => {
  for (const key of ['=', '+']) expect(zoomAfter(-1, press(key), false)).toBe(-0.5)
  for (const key of ['-', '_']) expect(zoomAfter(0, press(key), false)).toBe(-0.5)
  expect(zoomAfter(2, press('0'), false)).toBe(0)
})
it('stops while the window is still usable', () => {
  expect(zoomAfter(3, press('='), false)).toBe(3)
  expect(zoomAfter(-2, press('-'), false)).toBe(-2)
})
it('uses Cmd on a Mac, and leaves other keys alone', () => {
  expect(zoomAfter(0, press('=', { meta: true }), true)).toBe(0.5)
  expect(zoomAfter(0, press('='), true)).toBeNull()
  // AltGr counts as Ctrl and Alt on Windows, and types ordinary characters.
  for (const input of [press('=', {}), press('0', { control: true, alt: true }), press('f'), { ...press('='), type: 'keyUp' as const }]) expect(zoomAfter(0, input, false)).toBeNull()
})
