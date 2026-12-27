import { useEffect, useState } from 'react'
import { APP_NAME, TAGLINE } from '@shared/brand'
import { PROVIDERS } from '@shared/providers'
import { unwrap, useApp } from '../state'

export function Welcome() {
  const { settings, showTeam, startDemo, connect, attempt } = useApp()
  const [ollamaModels, setOllamaModels] = useState(0)
  const hasTeam = settings.members.length > 0

  useEffect(() => {
    if (!hasTeam) void attempt(async () => setOllamaModels((await unwrap(window.app.findOllama())).models))
  }, [hasTeam, attempt])

  if (hasTeam) {
    return (
      <section className="welcome">
        <h2>Ready when you are</h2>
        <ul className="roster">
          {settings.members.map((m) => (
            <li key={m.id}><i style={{ background: m.color }} />{m.name}</li>
          ))}
        </ul>
        {settings.members.length === 1 && (
          <p>{settings.members[0]!.name} will answer on its own for now. <button className="link" onClick={() => showTeam(true)}>Add a second AI</button> to start splitting work.</p>
        )}
      </section>
    )
  }

  return (
    <section className="welcome">
      <h2 className="display">{TAGLINE}</h2>
      <p>
        Connect the AIs you use. {APP_NAME} splits each request into parts, gives every part to whichever one is
        best at it, and brings the results together.
      </p>
      <div className="actions">
        <button className="button primary" onClick={() => showTeam(true)}>Connect an AI</button>
        {ollamaModels > 0 && (
          <button
            className="button"
            onClick={() => void attempt(async () => {
              await connect({ kind: 'ollama', label: '', baseURL: PROVIDERS.ollama.baseURL, apiKey: '' })
              showTeam(true)
            })}
          >
            Use Ollama on this computer
          </button>
        )}
        <button className="button" onClick={() => void startDemo()}>Try the demo</button>
      </div>
      <p className="fine">The demo is simulated. It needs no key and contacts no AI.</p>
    </section>
  )
}
