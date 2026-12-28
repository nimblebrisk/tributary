import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import { RUN_CHANNEL, type RequestName, type Requests, type Result } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { ProviderKindSchema, StrengthsSchema, type Connection } from '@shared/types'
import { KNOWN_AGENTS } from './agents/known'
import { findProgram, splitCommand } from './agents/launch'
import { WaitingFiles } from './files/attachments'
import { checkFolder } from './files/folder'
import { notifyFinished } from './notify'
import type { Generate } from './orchestrator/run'
import { createProvider } from './providers'
import { missingKey, type Provider } from './providers/types'
import { Runs } from './runs'
import type { Secrets } from './secrets'
import { generateWithin, isKnownFree, limitMessage, type Spending } from './spending'
import type { Store } from './store'
import { checkServerURL, withModels, withoutConnection } from './team'
import { describeSystem } from './trouble'
import { findUpdate } from './updates'

const id = z.string().min(1).max(300)
const modelOption = z.object({ id, name: z.string().min(1).max(120), maxOutput: z.number().int().positive().nullable(), images: z.boolean().optional() })
const prompt = z.string().trim().min(1)

/** Arguments arrive from the window, so every request is checked before it runs. */
const ARGUMENTS = {
  getState: z.tuple([]),
  connect: z.tuple([
    z.object({ kind: ProviderKindSchema, label: z.string().max(60), baseURL: z.string().max(2000), apiKey: z.string().max(2000), command: z.string().max(2000).optional() })
  ]),
  disconnect: z.tuple([id]),
  listModels: z.tuple([id]),
  setModels: z.tuple([id, z.array(modelOption).max(200)]),
  setStrengths: z.tuple([id, StrengthsSchema]),
  setLead: z.tuple([id.nullable()]),
  setCheckWork: z.tuple([z.boolean()]),
  getSpending: z.tuple([]),
  setMonthlyLimit: z.tuple([z.number().min(0.01).max(1_000_000).nullable()]),
  findUpdate: z.tuple([]),
  setCheckForUpdates: z.tuple([z.boolean()]),
  findOllama: z.tuple([]),
  findAgents: z.tuple([]),
  listConversations: z.tuple([]),
  getConversation: z.tuple([id]),
  deleteConversation: z.tuple([id]),
  renameConversation: z.tuple([id, z.string().trim().min(1).max(120)]),
  searchConversations: z.tuple([z.string().trim().min(1).max(200)]),
  chooseFolder: z.tuple([]),
  addFile: z.tuple([z.string().max(300), z.instanceof(Uint8Array)]),
  getImage: z.tuple([id, id]),
  send: z.tuple([id.nullable(), prompt, z.string().max(4096).nullable(), z.array(id)]),
  redo: z.tuple([id, id, prompt.nullable()]),
  stop: z.tuple([id]),
  applyChanges: z.tuple([id, id]),
  undoChanges: z.tuple([id, id]),
  discardChanges: z.tuple([id, id])
} satisfies { [K in RequestName]: z.ZodType<Parameters<Requests[K]>> }

/** Lets an answer be stopped while the system is still asking the user about the keychain. */
const untilAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    work.then(resolve, reject)
  })

type Handlers = { [K in RequestName]: (...args: Parameters<Requests[K]>) => Promise<ReturnType<Requests[K]>> }

export function registerRequests(store: Store, secrets: Secrets, spending: Spending, contents: WebContents, workspaces: string): Runs {
  const findConnection = (connectionId: string): Connection => {
    const connection = store.settings.connections.find((c) => c.id === connectionId)
    if (!connection) throw new Error('That AI is no longer connected.')
    return connection
  }
  const providerFor = async (connectionId: string): Promise<Provider> => {
    const connection = findConnection(connectionId)
    const key = await secrets.get(connectionId)
    if (!key && PROVIDERS[connection.kind].key === 'required') throw missingKey(connection.label)
    return createProvider(connection, key, workspaces)
  }

  const generate: Generate = async (member, request) =>
    generateWithin(
      await untilAborted(providerFor(member.connectionId), request.signal), findConnection(member.connectionId), member, spending, () => store.settings.monthlyLimit,
      { ...request, model: member.model, maxOutput: member.maxOutput }
    )

  const runs = new Runs(store, generate, (message) => {
    if (!contents.isDestroyed()) contents.send(RUN_CHANNEL, message)
  }, workspaces, (conversation) => notifyFinished(BrowserWindow.fromWebContents(contents), conversation), () => {
    const { monthlyLimit } = store.settings
    if (monthlyLimit === null || !spending.hasReached(monthlyLimit)) return null
    return { message: limitMessage(monthlyLimit), isFree: (member) => isKnownFree(findConnection(member.connectionId), member) }
  })

  const waiting = new WaitingFiles()
  const check = (folder: string): Promise<string> => checkFolder(folder, app.getPath('userData'))

  /** Folders the user picked in the system's own dialog. The window can't add to this by itself. */
  const pickedFolders = new Set<string>()

  /** Adding a program to run is confirmed outside the window, so nothing shown in it can do that alone. */
  const confirmAgent = async (command: string): Promise<void> => {
    if (splitCommand(command).length === 0) throw new Error('Enter the command that starts the agent.')
    const window = BrowserWindow.fromWebContents(contents)
    if (!window) throw new Error('Not allowed.')
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', buttons: ['Cancel', 'Run and Add'], defaultId: 0, cancelId: 0,
      message: 'Only add agents you trust',
      detail: `${command.trim()}\n\nThis program will run with your access to this computer. It gets a copy of any folder you attach, but Tributary can’t stop it from reading or changing other files, or from running commands.`
    })
    if (response !== 1) throw new Error('The agent wasn’t added.')
  }

  const handlers: Handlers = {
    getState: async () => ({
      settings: store.settings, platform: process.platform,
      version: app.getVersion(), system: describeSystem()
    }),

    async connect({ kind, label, baseURL, apiKey, command = '' }) {
      const info = PROVIDERS[kind]
      const key = apiKey.trim()
      if (info.key === 'required' && !key) throw new Error(`Paste your ${info.label} API key first.`)
      if (kind === 'agent') await confirmAgent(command)
      const name = label.trim() || info.label
      const address = info.editableURL ? checkServerURL(baseURL, key !== '') : info.baseURL
      // Connecting something again updates it. There can be several servers and agents, so those are told apart by what the user entered.
      const existing = store.settings.connections.find((c) => c.kind === kind && (
        kind === 'custom' ? c.label === name && c.baseURL === address : kind !== 'agent'
      ))
      const connection: Connection = {
        id: existing?.id ?? crypto.randomUUID(),
        kind,
        label: name,
        baseURL: address,
        ...(kind === 'agent' && { command: command.trim() })
      }
      const models = await createProvider(connection, key, workspaces).listModels()
      const keyIsSaved = await secrets.set(connection.id, key)
      const connections = [...store.settings.connections.filter((c) => c.id !== connection.id), connection]
      const settings = { ...store.settings, connections }
      await store.saveSettings(kind === 'demo' ? withModels(settings, connection, models) : settings)
      return { settings: store.settings, connectionId: connection.id, keyIsSaved }
    },

    async disconnect(connectionId) {
      await secrets.remove(connectionId)
      return store.saveSettings(withoutConnection(store.settings, connectionId))
    },

    listModels: async (connectionId) => (await providerFor(connectionId)).listModels(),
    setModels: async (connectionId, models) =>
      store.saveSettings(withModels(store.settings, findConnection(connectionId), models)),
    setStrengths: async (memberId, strengths) =>
      store.saveSettings({
        ...store.settings,
        members: store.settings.members.map((m) => (m.id === memberId ? { ...m, strengths } : m))
      }),
    setLead: async (leadId) => store.saveSettings({ ...store.settings, leadId }),
    setCheckWork: async (checkWork) => store.saveSettings({ ...store.settings, checkWork }),
    getSpending: async () => spending.summary(),
    setMonthlyLimit: async (monthlyLimit) => store.saveSettings({ ...store.settings, monthlyLimit }),

    findUpdate: async () => (store.settings.checkForUpdates ? findUpdate(app.getVersion()) : null),
    setCheckForUpdates: async (checkForUpdates) => store.saveSettings({ ...store.settings, checkForUpdates }),

    async findOllama() {
      try {
        const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(800) })
        const body = z.object({ models: z.array(z.unknown()) }).parse(await response.json())
        return { running: true, models: body.models.length }
      } catch {
        return { running: false, models: 0 }
      }
    },

    async findAgents() {
      const found = await Promise.all(
        (['opencode', 'kilo'] as const).map(async (kind) => ((await findProgram(KNOWN_AGENTS[kind].program)) ? [kind] : []))
      )
      return found.flat()
    },

    listConversations: () => runs.listConversations(),
    searchConversations: (query) => runs.searchConversations(query),
    async renameConversation(conversationId, title) {
      await runs.rename(conversationId, title)
      return runs.listConversations()
    },
    getConversation: (conversationId) => runs.getConversation(conversationId),
    async deleteConversation(conversationId) {
      await runs.delete(conversationId)
      return runs.listConversations()
    },
    async chooseFolder() {
      const window = BrowserWindow.fromWebContents(contents)
      if (!window) return null
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Choose a folder to work in', buttonLabel: 'Attach', properties: ['openDirectory', 'createDirectory']
      })
      const [picked] = filePaths
      if (canceled || !picked) return null
      const folder = await check(picked)
      pickedFolders.add(folder)
      return folder
    },
    addFile: async (name, data) => waiting.add(name, data),
    async getImage(conversationId, attachmentId) {
      const data = await store.readAttachment(conversationId, attachmentId)
      if (!data) throw new Error('That image is no longer available.')
      return data
    },
    async send(conversationId, prompt, folder, attachmentIds) {
      if (folder !== null) {
        const saved = conversationId ? (await runs.getConversation(conversationId)).folder : null
        if (folder !== saved && !pickedFolders.has(folder)) throw new Error('Choose the folder again to attach it.')
      }
      const message = { prompt, folder: folder && (await check(folder)), files: waiting.get(attachmentIds) }
      const started = await runs.start(conversationId, message, store.settings)
      waiting.forget(attachmentIds)
      return started
    },
    redo: (conversationId, turnId, prompt) => runs.redo(conversationId, turnId, prompt, store.settings, check),
    stop: (conversationId) => runs.stop(conversationId),
    applyChanges: (conversationId, turnId) => runs.settleChanges(conversationId, turnId, 'applied'),
    undoChanges: (conversationId, turnId) => runs.settleChanges(conversationId, turnId, 'undone'),
    discardChanges: (conversationId, turnId) => runs.settleChanges(conversationId, turnId, 'discarded')
  }

  const register = <K extends RequestName>(name: K): void => {
    ipcMain.handle(name, async (event, ...args): Promise<Result<ReturnType<Requests[K]>>> => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return { ok: false, error: 'Not allowed.' }
      const parsed = ARGUMENTS[name].safeParse(args)
      if (!parsed.success) return { ok: false, error: 'Something in that request wasn’t valid.' }
      try {
        return { ok: true, value: await handlers[name](...(parsed.data as Parameters<Requests[K]>)) }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    })
  }
  for (const name of Object.keys(handlers) as RequestName[]) register(name)
  return runs
}
