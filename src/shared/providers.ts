import type { ProviderKind, Settings, Strengths } from './types'

export interface ProviderInfo {
  label: string
  blurb: string
  baseURL: string
  /** Whether the user can type their own server address. */
  editableURL: boolean
  key: 'required' | 'optional' | 'none'
  keyURL?: string
  /** Where to get it, for programs that run on this computer. */
  site?: string
}

export const PROVIDERS: Record<ProviderKind, ProviderInfo> = {
  anthropic: {
    label: 'Anthropic', blurb: 'Claude models', baseURL: 'https://api.anthropic.com',
    editableURL: false, key: 'required', keyURL: 'https://platform.claude.com/settings/keys'
  },
  openai: {
    label: 'OpenAI', blurb: 'GPT models', baseURL: 'https://api.openai.com/v1',
    editableURL: false, key: 'required', keyURL: 'https://platform.openai.com/api-keys'
  },
  google: {
    label: 'Google', blurb: 'Gemini models', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    editableURL: false, key: 'required', keyURL: 'https://aistudio.google.com/apikey'
  },
  openrouter: {
    label: 'OpenRouter', blurb: 'Hundreds of models, one key', baseURL: 'https://openrouter.ai/api/v1',
    editableURL: false, key: 'required', keyURL: 'https://openrouter.ai/settings/keys'
  },
  ollama: {
    label: 'Ollama', blurb: 'Private, on this computer', baseURL: 'http://127.0.0.1:11434/v1',
    editableURL: true, key: 'none'
  },
  custom: {
    label: 'Other', blurb: 'Any OpenAI-compatible server', baseURL: '',
    editableURL: true, key: 'optional'
  },
  opencode: {
    label: 'opencode', blurb: 'Uses its own models', baseURL: '',
    editableURL: false, key: 'none', site: 'https://opencode.ai'
  },
  kilo: {
    label: 'Kilo', blurb: 'Uses its own models', baseURL: '',
    editableURL: false, key: 'none', site: 'https://kilo.ai'
  },
  agent: {
    label: 'Other agent', blurb: 'Any agent that speaks ACP', baseURL: '',
    editableURL: false, key: 'none'
  },
  demo: {
    label: 'Demo team', blurb: 'Simulated, no key needed', baseURL: '',
    editableURL: false, key: 'none'
  }
}

/** Order of the tiles in the "Add an AI" grid. */
export const ADDABLE: ProviderKind[] = ['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'custom']

/** Coding agents: programs on this computer that bring their own models and tools. */
export const AGENTS = ['opencode', 'kilo', 'agent'] as const satisfies ProviderKind[]
export const isAgent = (kind: ProviderKind): boolean => (AGENTS as readonly ProviderKind[]).includes(kind)

export const MEMBER_COLORS = ['#0f9b92', '#e8623a', '#3f6be0', '#d39a12', '#c4447a', '#5f9438', '#7a6a58', '#2c8fc4']

/** Whether everyone on the team runs on this computer, so nothing leaves it. */
export function staysLocal({ connections, members }: Settings): boolean {
  return members.every(({ connectionId, model }) => {
    const connection = connections.find((c) => c.id === connectionId)
    if (connection?.kind === 'demo') return true
    // Only Ollama is known to run models itself. Other local servers may pass requests on, and so
    // does Ollama for models with "cloud" in their tag.
    if (connection?.kind !== 'ollama' || /[:-]cloud$/.test(model)) return false
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(connection.baseURL).hostname)
  })
}

/** Under five billion parameters, going by the name: "qwen3:1.7b", but not the "a3b" in "qwen3:30b-a3b". */
export const isTiny = (model: string): boolean => /(^|[^0-9.a-z])e?[0-4](\.\d+)?b\b/i.test(model)

/**
 * A neutral starting point, not a benchmark. It only reads size and purpose hints from
 * the model's name; it does not claim one company's models beat another's. Users adjust it.
 */
export function suggestStrengths(model: string): Strengths {
  const name = model.toLowerCase()
  // Below 3, so these aren't asked to check anyone's work. The one tested missed most of the mistakes it was shown.
  if (isTiny(name)) return { coding: 2, reasoning: 2, math: 2, writing: 2, knowledge: 2, quick: 4 }
  const small = /(haiku|(?<!ge)mini|nano|lite|flash|luna|small|tiny|instant|(^|[^0-9.a-z])e?[5-8](\.\d+)?b\b)/.test(name)
  const coder = /(code|coder|codex|codestral|devstral)/.test(name)
  const base = small ? 3 : 4
  return {
    coding: coder ? 5 : base,
    reasoning: base,
    math: base,
    writing: coder ? 2 : base,
    knowledge: base,
    quick: small ? 5 : 2
  }
}
