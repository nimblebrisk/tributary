import { Notification, type BrowserWindow } from 'electron'
import { SHOW_CHANNEL } from '@shared/ipc'
import type { Conversation } from '@shared/types'

/** Kept here because a notification that's cleaned up from memory stops responding to clicks. */
const showing = new Map<string, Notification>()

/** Says an answer is ready, if the user is looking at something else. */
export function notifyFinished(window: BrowserWindow | null, { id, title, turns }: Conversation): void {
  const status = turns.at(-1)?.status
  if (!window || window.isDestroyed() || window.isFocused() || status === 'stopped' || !Notification.isSupported()) return
  showing.get(id)?.close()
  const notification = new Notification({ title, body: status === 'failed' ? 'This couldn’t be finished.' : 'Your answer is ready.' })
  const forget = (): void => { if (showing.get(id) === notification) showing.delete(id) }
  notification.on('close', forget)
  notification.on('click', () => {
    forget()
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    window.webContents.send(SHOW_CHANNEL, id)
  })
  showing.set(id, notification)
  notification.show()
}
