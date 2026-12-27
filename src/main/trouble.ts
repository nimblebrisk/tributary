import { app, BrowserWindow, dialog, shell } from 'electron'
import { APP_NAME, reportURL } from '@shared/brand'

/** Such as "macOS 26.5, arm64". */
export function describeSystem(): string {
  const version = process.getSystemVersion()
  // Windows 11 still calls itself 10.0. Only its build number, from 22000 up, tells them apart.
  const windows = Number(version.split('.')[2]) >= 22_000 ? 'Windows 11, version' : 'Windows'
  const name = process.platform === 'win32' ? windows : ({ darwin: 'macOS', linux: 'Linux' } as Partial<Record<NodeJS.Platform, string>>)[process.platform] ?? process.platform
  return `${name} ${version}, ${process.arch}`
}

/** For when the app can't open at all, so there's no window to say it in. */
export async function explainFailedStart(error: unknown): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'error', title: APP_NAME, buttons: ['Quit', 'Open Data Folder', 'Report a Problem'], defaultId: 0, cancelId: 0,
    message: `${APP_NAME} couldn’t start`,
    detail: `${error instanceof Error ? error.message : String(error)}\n\nIt keeps its files in ${app.getPath('userData')}. Check that the folder can be opened and the disk isn’t full, then try again.`
  })
  if (response === 1) await shell.openPath(app.getPath('userData'))
  if (response === 2) await shell.openExternal(reportURL(app.getVersion(), describeSystem()))
}

/** Offers to bring the window back if the process that draws it stops. Answers being written carry on without it. */
export function watchForCrashes(window: BrowserWindow): void {
  let asking = false
  window.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit' || asking || window.isDestroyed()) return
    asking = true
    void dialog.showMessageBox(window, {
      type: 'error', title: APP_NAME, buttons: ['Reload', 'Quit'], defaultId: 0, cancelId: 0,
      message: 'The window stopped working',
      detail: `Your conversations are saved. Reload to carry on.${reason === 'oom' ? ' It ran out of memory, so closing other apps may help.' : ''}`
    }).then(({ response }) => {
      asking = false
      if (response === 1) app.quit()
      else if (!window.isDestroyed()) window.webContents.reload()
    })
  })
}
