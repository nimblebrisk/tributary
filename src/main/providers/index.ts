import type { Connection } from '@shared/types'
import { AgentProvider } from './agent'
import { AnthropicProvider } from './anthropic'
import { DemoProvider } from './demo'
import { OllamaProvider } from './ollama'
import { OpenAIProvider } from './openai'
import { OpenAICompatibleProvider } from './openaiCompatible'
import type { Provider } from './types'

/** `scratch` is a folder for agents' temporary files. */
export function createProvider(connection: Connection, apiKey: string, scratch: string): Provider {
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
