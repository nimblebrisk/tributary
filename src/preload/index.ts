import { contextBridge, ipcRenderer, webFrame, type IpcRendererEvent } from 'electron'
import { REQUEST_NAMES, RUN_CHANNEL, SHOW_CHANNEL } from '@shared/ipc'

const listenOn = (channel: string) => (listener: (message: unknown) => void) => {
  const handler = (_event: IpcRendererEvent, message: unknown): void => listener(message)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const bridge: Record<string, unknown> = { onRun: listenOn(RUN_CHANNEL), onShow: listenOn(SHOW_CHANNEL) }
for (const name of REQUEST_NAMES) bridge[name] = (...args: unknown[]) => ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld('app', bridge)

// The window's own buttons don't zoom with the page, so the space left for them has to allow for it.
const noteZoom = (): void => document.documentElement?.style.setProperty('--zoom', String(webFrame.getZoomFactor()))
window.addEventListener('DOMContentLoaded', noteZoom)
window.addEventListener('resize', noteZoom)
