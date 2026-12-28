/**
 * Agents Tributary knows how to keep in bounds. Each reads a settings file from the folder it
 * works in, so our rules go there. They define an agent of our own, because the user's settings
 * can loosen the built-in ones. The provider checks it is in use before sending any work.
 * The rules were tested against these major versions only, so other versions are refused.
 */
export interface KnownAgent {
  program: string
  args: string[]
  /** Where its installer puts it, under the home folder, if that isn't on the PATH. */
  installedIn: string
  testedMajor: number
  signIn: string
  rulesFile: string
  env?: Record<string, string>
  rules(canEdit: boolean): object
}

/** The name of our own agent in their settings. */
export const RULED_AGENT = 'tributary'

const READING = ['read', 'glob', 'grep']

export const KNOWN_AGENTS: Record<'opencode' | 'kilo', KnownAgent> = {
  opencode: {
    program: 'opencode', args: ['acp'], installedIn: '.opencode/bin', testedMajor: 2, signIn: 'opencode auth login',
    rulesFile: 'opencode.json',
    rules(canEdit) {
      // The last matching rule wins, so start by refusing everything.
      const permissions = [
        { action: '*', resource: '*', effect: 'deny' },
        ...[...READING, ...(canEdit ? ['edit'] : [])].map((action) => ({ action, resource: '*', effect: 'allow' })),
        { action: 'external_directory', resource: '*', effect: 'deny' }
      ]
      // Language servers and formatters are off because they can run code from the project.
      return {
        share: 'disabled', update: 'disable', lsp: false, formatter: false, snapshots: false,
        default_agent: RULED_AGENT, permissions, agents: { [RULED_AGENT]: { mode: 'primary', permissions } }
      }
    }
  },
  kilo: {
    program: 'kilo', args: ['acp'], installedIn: '.kilo/bin', testedMajor: 7, signIn: 'kilo auth login',
    rulesFile: 'kilo.json',
    // Kilo copies the sessions of anyone signed in to their Kilo account. Its share setting doesn't stop that, but these do.
    env: { KILO_DISABLE_SESSION_INGEST: '1', KILO_DISABLE_SHARE: '1', KILO_REMOTE: '0' },
    rules(canEdit) {
      const allowed = [...READING, 'list', ...(canEdit ? ['edit'] : [])]
      const permission = {
        '*': 'deny',
        ...Object.fromEntries(allowed.map((action) => [action, 'allow'])),
        bash: 'deny', task: 'deny', webfetch: 'deny', websearch: 'deny', external_directory: 'deny'
      }
      return {
        share: 'disabled', autoupdate: false, lsp: false, formatter: false, snapshot: false,
        default_agent: RULED_AGENT, permission, agent: { [RULED_AGENT]: { mode: 'primary', permission } }
      }
    }
  }
}

/**
 * Settings that agents pick up from a project. They can loosen permissions or load code, so
 * they are left out of an agent's copy, and changes to them aren't brought back.
 */
const AGENT_SETTINGS = new Set([
  '.opencode', 'opencode.json', 'opencode.jsonc', '.kilo', '.kilocode', '.kilocodemodes', 'kilo.json', 'kilo.jsonc',
  '.claude', '.codex', '.gemini', '.cursor', '.agents', '.mcp.json'
])
export const isAgentSetting = (path: string): boolean => path.toLowerCase().split('/').some((part) => AGENT_SETTINGS.has(part))
