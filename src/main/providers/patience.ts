import { ProviderError, type Provider } from './types'

/** How long an online service or agent can be silent. Some models think for minutes without a word. */
const PATIENCE_MS = 4 * 60_000

/**
 * Gives up on a request once nothing at all has arrived for a while, so the work can go to someone
 * else. Not for models on the user's own computer or network, which can be slow and still be fine.
 */
export function impatient(provider: Provider, label: string, patience = PATIENCE_MS): Provider {
  return {
    listModels: () => provider.listModels(),
    async generate(request) {
      const givenUp = new AbortController()
      let timer: NodeJS.Timeout | undefined
      const onSign = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => givenUp.abort(), request.patience ?? patience)
      }
      onSign()
      try {
        return await provider.generate({
          ...request, onSign,
          onStep: () => { onSign(); request.onStep?.() },
          signal: AbortSignal.any([request.signal, givenUp.signal])
        })
      } catch (error) {
        if (givenUp.signal.aborted && !request.signal.aborted) throw new ProviderError('offline', `${label} took too long to respond.`)
        throw error
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
