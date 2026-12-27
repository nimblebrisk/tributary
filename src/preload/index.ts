import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { REQUEST_NAMES, RUN_CHANNEL, type RunMessage } from '@shared/ipc'

const bridge: Record<string, unknown> = {
  onRun(listener: (message: RunMessage) => void) {
    const handler = (_event: IpcRendererEvent, message: RunMessage): void => listener(message)
    ipcRenderer.on(RUN_CHANNEL, handler)
    return () => ipcRenderer.removeListener(RUN_CHANNEL, handler)
  }
}
for (const name of REQUEST_NAMES) bridge[name] = (...args: unknown[]) => ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld('app', bridge)
