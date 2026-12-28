import type { Connection } from '@shared/types'
import { AgentProvider } from './agent'
import { AnthropicProvider } from './anthropic'
import { DemoProvider } from './demo'
import { OllamaProvider } from './ollama'
import { OpenAIProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatible'
import { isLocalHost } from '../team'
import { impatient } from './patience'
import type { Provider } from './types'

/** `scratch` is a folder for agents' temporary files. */
export function createProvider(connection: Connection, apiKey: string, scratch: string): Provider {
  const provider = build(connection, apiKey, scratch)
  const { kind, label, baseURL } = connection
  const isLocal = kind === 'demo' || kind === 'ollama' || (kind === 'custom' && isLocalHost(new URL(baseURL).hostname))
  return isLocal ? provider : impatient(provider, label)
}

function build(connection: Connection, apiKey: string, scratch: string): Provider {
  const { kind, label, baseURL } = connection
  switch (kind) {
    case 'anthropic':
      return new AnthropicProvider(label, baseURL, apiKey)
    case 'openai':
      return new OpenAIProvider(label, baseURL, apiKey)
    case 'ollama':
      return new OllamaProvider(label, baseURL)
    case 'opencode':
    case 'kilo':
    case 'agent':
      return new AgentProvider(connection, scratch)
    case 'demo':
      return new DemoProvider()
    default:
      return new OpenAICompatibleProvider(kind, label, baseURL, apiKey)
  }
}
