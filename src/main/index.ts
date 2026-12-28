import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, session, shell } from 'electron'
import { APP_ID, APP_NAME } from '@shared/brand'
import { registerRequests } from './ipc'
import type { Runs } from './runs'
import { Secrets } from './secrets'
import { Spending } from './spending'
import { Store } from './store'
import { explainFailedStart, watchForCrashes } from './trouble'
import { handleZoomKeys } from './zoom'

// Chromium only looks for the system keychain on desktops it recognises. On others, such as
// niri, Sway or Hyprland, it would fall back to storing keys unprotected, so ask for it by name.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('password-store')) {
  const recognised = /gnome|kde|xfce|cinnamon|pantheon|deepin|ukui|unity/i
  if (!recognised.test(process.env['XDG_CURRENT_DESKTOP'] ?? '')) {
    app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
  }
}

app.setName(APP_NAME)
app.setAppUserModelId(APP_ID)

let window: BrowserWindow | null = null
let runs: Runs | null = null
let spending: Spending | null = null

const overlay = (): Electron.TitleBarOverlayOptions => ({
  color: '#00000000',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#dcebec' : '#12282d',
  height: 48
})

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    width: 1180, height: 800, minWidth: 420, minHeight: 520,
    title: APP_NAME,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a1518' : '#e4eeee',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    // On a Mac, the buttons sit inside the corner of the sidebar.
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 24, y: 24 } } : { titleBarOverlay: overlay() }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false
    }
  })
  created.once('ready-to-show', () => created.show())

  // Links open in the user's browser; the app window itself never navigates away, only reloads.
  created.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  created.webContents.on('will-navigate', (event) => {
    if (event.url !== created.webContents.getURL()) event.preventDefault()
  })
  return created
}

function loadWindow(target: BrowserWindow): void {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServer) void target.loadURL(devServer)
  else void target.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

async function start(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))

  const store = new Store(app.getPath('userData'))
  const secrets = new Secrets(app.getPath('userData'))
  spending = new Spending(app.getPath('userData'))
  // Agents' temporary copies. Any still here were left by a crash.
  const workspaces = join(app.getPath('userData'), 'workspaces')
  await Promise.all([store.load(), secrets.load(), spending.load(), rm(workspaces, { recursive: true, force: true })])

  window = createWindow()
  watchForCrashes(window)
  handleZoomKeys(window.webContents)
  runs = registerRequests(store, secrets, spending, window.webContents, workspaces)
  loadWindow(window)

  nativeTheme.on('updated', () => {
    if (process.platform !== 'darwin') window?.setTitleBarOverlay(overlay())
  })
  window.on('closed', () => {
    window = null
    app.quit()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })

  // Give a running answer the chance to stop cleanly and save.
  let saved = false
  app.on('before-quit', (event) => {
    if (saved || !runs) return
    event.preventDefault()
    void runs.stopAll().then(() => spending?.finishSaving()).finally(() => {
      saved = true
      app.quit()
    })
  })

  // Not awaited at the top level: Electron waits for this module to finish before it is ready.
  void app.whenReady().then(start).catch(async (error) => {
    await explainFailedStart(error)
    app.exit(1)
  })
}
