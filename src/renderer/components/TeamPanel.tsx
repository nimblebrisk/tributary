import { Check, ExternalLink, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ADDABLE, AGENTS, isAgent, PROVIDERS } from '@shared/providers'
import { RESULTS_DATE, suggest, type Basis } from '@shared/ratings'
import { SKILL_INFO, SKILLS, type Connection, type Member, type ModelOption, type ProviderKind } from '@shared/types'
import { useLens } from '../lens'
import { animate, Reveal, useGlide, useMarker } from '../motion'
import { unwrap, useApp } from '../state'
import { Spending } from './Spending'

export function TeamPanel() {
  const { settings, keysAreSaved, showTeam } = useApp()
  const [tab, setTab] = useState<'ais' | 'strengths' | 'spending'>('ais')
  const [adding, setAdding] = useState<ProviderKind | null>(null)
  const [choosing, setChoosing] = useState<string | null>(
    // Just connected but nothing picked yet: go straight to choosing models.
    settings.connections.find((c) => !settings.members.some((m) => m.connectionId === c.id))?.id ?? null
  )
  const [installed, setInstalled] = useState<ProviderKind[]>([])
  const lens = useLens<HTMLDivElement>({ radius: 32, rim: 32, bend: 52, blur: 5 })
  const tabs = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const oldHeight = useRef(0)
  useMarker(tabs, '[aria-selected=true]', tab)
  useGlide(page, settings.connections)

  // Open out of whatever was clicked.
  useLayoutEffect(() => {
    const panel = lens.current
    const from = document.activeElement
    if (!panel || !from || from === document.body) return
    const { x, y, width, height } = from.getBoundingClientRect()
    panel.style.transformOrigin = `${x + width / 2 - panel.offsetLeft}px ${y + height / 2 - panel.offsetTop}px`
  }, [lens])

  useLayoutEffect(() => {
    if (oldHeight.current) animate(body.current!, [oldHeight.current, body.current!.offsetHeight].map((height) => ({ height: `${height}px`, overflow: 'hidden' })), 450)
  }, [tab])
  const showTab = (next: typeof tab): void => {
    oldHeight.current = body.current!.offsetHeight
    setTab(next)
  }

  useEffect(() => {
    void unwrap(window.app.findAgents()).then(setInstalled, () => {})
  }, [])

  const tile = (kind: ProviderKind) => {
    const info = PROVIDERS[kind]
    const connected = kind !== 'custom' && kind !== 'agent' && settings.connections.some((c) => c.kind === kind)
    return (
      <button key={kind} className="tile" aria-pressed={adding === kind} onClick={() => setAdding(adding === kind ? null : kind)}>
        <strong>{info.label}{connected && <Check size={14} aria-label="connected" />}</strong>
        <span>{info.site && !installed.includes(kind) ? 'Not installed' : info.blurb}</span>
      </button>
    )
  }
  const form = adding && (
    <ConnectForm key={adding} kind={adding} installed={installed.includes(adding)} onConnected={(id) => { setAdding(null); setChoosing(id) }} />
  )

  return (
    <div className="scrim" onClick={() => showTeam(false)}>
      <div ref={lens} className="glass team" role="dialog" aria-modal="true" aria-label="Team" onClick={(event) => event.stopPropagation()}>
        <header>
          <div ref={tabs} className="tabs marked" role="tablist">
            <button role="tab" aria-selected={tab === 'ais'} onClick={() => showTab('ais')}>AIs</button>
            <button role="tab" aria-selected={tab === 'strengths'} onClick={() => showTab('strengths')}>Strengths</button>
            <button role="tab" aria-selected={tab === 'spending'} onClick={() => showTab('spending')}>Spending</button>
          </div>
          <button className="icon-button" onClick={() => showTeam(false)} aria-label="Close"><X size={18} /></button>
        </header>

        <div ref={body} className="team-body">
          {tab === 'strengths' ? <Strengths /> : tab === 'spending' ? <Spending /> : (
            <div ref={page} className="tab-page">
              {!keysAreSaved && (
                <p className="status problem">
                  Your key couldn’t be stored securely, so it’ll be forgotten when you close the app. If your system asked for access and you said no, restart the app and add the key again to save it.
                </p>
              )}
              {settings.connections.map((connection) => (
                <ConnectionRow
                  key={connection.id}
                  connection={connection}
                  open={choosing === connection.id}
                  onToggle={() => setChoosing(choosing === connection.id ? null : connection.id)}
                />
              ))}
              <h3>Add an AI</h3>
              <div className="tiles">{ADDABLE.map(tile)}</div>
              <Reveal>{adding && !isAgent(adding) && form}</Reveal>
              <h3>Add a coding agent</h3>
              <div className="tiles">{AGENTS.map(tile)}</div>
              <Reveal>{adding && isAgent(adding) && form}</Reveal>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ConnectForm({ kind, installed, onConnected }: { kind: ProviderKind; installed: boolean; onConnected: (id: string) => void }) {
  const info = PROVIDERS[kind]
  const connect = useApp((s) => s.connect)
  const [apiKey, setApiKey] = useState('')
  const [baseURL, setBaseURL] = useState(info.baseURL)
  const [label, setLabel] = useState('')
  const [command, setCommand] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    setChecking(true)
    setError(null)
    try {
      onConnected(await connect({ kind, label, baseURL, apiKey, command }))
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem))
      setChecking(false)
    }
  }

  if (info.site && !installed) {
    return (
      <div className="connect">
        <p>
          {info.label} isn’t on this computer yet. <a href={info.site} target="_blank" rel="noreferrer">Get {info.label} <ExternalLink size={12} /></a>, sign in to it once, then reopen this panel.
        </p>
      </div>
    )
  }
  return (
    <form className="connect" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      {info.site && (
        <p className="muted">
          {info.label} uses its own account and models. It works on a copy of your folder with commands and web access turned off, and you review its changes before anything is saved. Some free models keep what they’re sent, so check before sharing private files.
        </p>
      )}
      {(kind === 'custom' || kind === 'agent') && (
        <label>Name<input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'agent' ? 'Gemini CLI' : 'LM Studio'} maxLength={60} autoFocus /></label>
      )}
      {kind === 'agent' && (
        <>
          <label>Start command<input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="gemini --acp" spellCheck={false} /></label>
          <p className="muted">It gets a copy of your folder, but Tributary can’t limit what it does on your computer. Only add agents you trust.</p>
        </>
      )}
      {info.editableURL && (
        <label>Server address<input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="http://localhost:1234/v1" spellCheck={false} /></label>
      )}
      {info.key !== 'none' && (
        <label>
          <span>
            API key{info.key === 'optional' && ' (if it needs one)'}
            {info.keyURL && <a href={info.keyURL} target="_blank" rel="noreferrer">Get a key <ExternalLink size={12} /></a>}
          </span>
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" autoFocus={kind !== 'custom'} />
        </label>
      )}
      {error && <p className="status problem" role="alert">{error}</p>}
      <button className="button primary" disabled={checking}>{checking ? 'Checking…' : `Connect ${kind === 'custom' ? 'server' : kind === 'agent' ? 'agent' : info.label}`}</button>
    </form>
  )
}

function ConnectionRow({ connection, open, onToggle }: { connection: Connection; open: boolean; onToggle: () => void }) {
  const { settings, disconnect, ask } = useApp()
  const members = settings.members.filter((m) => m.connectionId === connection.id)
  return (
    <section className="connection" data-id={connection.id}>
      <div className="connection-head">
        <div>
          <strong>{connection.label}</strong>
          <span className="muted">{members.length === 0 ? 'No models chosen yet' : members.map((m) => m.name).join(', ')}</span>
        </div>
        <button className="button small" aria-expanded={open} onClick={onToggle}>{open ? 'Done' : 'Choose models'}</button>
        <button
          className="button small"
          onClick={() => {
            void ask({
              title: `Remove ${connection.label}?`, action: 'Remove',
              detail: `Its ${isAgent(connection.kind) ? '' : 'key and '}strength ratings will be deleted from this app.`
            }).then((agreed) => { if (agreed) void disconnect(connection.id) })
          }}
        >
          Remove
        </button>
      </div>
      <Reveal>{open && <ModelPicker connection={connection} members={members} />}</Reveal>
    </section>
  )
}

function ModelPicker({ connection, members }: { connection: Connection; members: Member[] }) {
  const setModels = useApp((s) => s.setModels)
  const [models, setAvailable] = useState<ModelOption[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  useEffect(() => {
    let current = true
    unwrap(window.app.listModels(connection.id)).then(
      (list) => current && setAvailable(list),
      (problem: Error) => current && setError(problem.message)
    )
    return () => { current = false }
  }, [connection.id])

  const chosen = new Set(members.map((m) => m.model))
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (models ?? []).filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(query))
  }, [models, search])

  if (error) return <p className="status problem">{error}</p>
  if (!models) return <p className="status working">Loading models</p>
  if (models.length === 0) {
    return (
      <p className="status">
        {connection.kind === 'ollama' ? <>Ollama is running but has no models yet. Install one with <code>ollama pull</code>, then come back.</> : 'This server has no models to choose from.'}
      </p>
    )
  }

  const toggle = (model: ModelOption): void => {
    const kept = members.map((m) => ({ id: m.model, name: m.name, maxOutput: m.maxOutput, images: m.images }))
    void setModels(connection.id, chosen.has(model.id) ? kept.filter((m) => m.id !== model.id) : [...kept, model])
  }
  return (
    <div className="picker">
      {models.length > 8 && <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${models.length} models`} aria-label="Search models" />}
      <ul>
        {shown.slice(0, 100).map((model) => (
          <li key={model.id}>
            <label>
              <input type="checkbox" checked={chosen.has(model.id)} onChange={() => toggle(model)} />
              <span>{model.name}</span>
              {model.name !== model.id && <code>{model.id}</code>}
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="status">No models match “{search}”.</p>}
      {shown.length > 100 && <p className="status">Showing 100 of {shown.length}. Search to narrow it down.</p>}
    </div>
  )
}

const resultsDate = new Date(RESULTS_DATE).toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })

const BASIS: Record<Basis, string> = {
  tested: 'From test results', earlier: 'From an earlier version', guess: 'Guess, no test results yet'
}

/** Says where a member's ratings came from, or offers the suggested ones if they're different. */
function RatingBasis({ member }: { member: Member }) {
  const { settings, setStrengths } = useApp()
  const kind = settings.connections.find((c) => c.id === member.connectionId)?.kind
  if (!kind || kind === 'demo') return null
  const { strengths, basis } = suggest(kind, member.model)
  if (SKILLS.every((skill) => strengths[skill] === member.strengths[skill])) return <small>{BASIS[basis]}</small>
  return (
    <button
      className="link" title={BASIS[basis]} aria-label={`Use suggested ratings for ${member.name}`}
      onClick={() => void setStrengths(member.id, strengths)}
    >
      Use suggested ratings
    </button>
  )
}

function Strengths() {
  const { settings, setStrengths, setLead, setCheckWork } = useApp()
  const { members, leadId, checkWork } = settings
  if (members.length === 0) return <p className="muted">Add an AI first, then rate what it’s good at here.</p>
  return (
    <div className="tab-page">
      <p className="muted">
        Each part of a request goes to whoever is rated highest for that kind of work. Starting ratings come from
        results published by Arena and Epoch AI ({resultsDate}), and from size for quick jobs. Adjust them as you learn
        who’s good at what. Zero means never.
      </p>
      <table className="strengths">
        <thead>
          <tr>
            <td />
            {SKILLS.map((skill) => <th key={skill} scope="col" title={SKILL_INFO[skill].hint}>{SKILL_INFO[skill].label}</th>)}
          </tr>
        </thead>
        <tbody>
          {members.map((member) => (
            <tr key={member.id} style={{ '--ink': member.color } as React.CSSProperties}>
              <th scope="row"><i />{member.name}<RatingBasis member={member} /></th>
              {SKILLS.map((skill) => {
                const value = member.strengths[skill]
                const best = value > 0 && value === Math.max(...members.map((m) => m.strengths[skill]))
                return (
                  <td key={skill} data-best={best}>
                    <input
                      type="range" min={0} max={5} step={1} value={value}
                      aria-label={`${member.name}, ${SKILL_INFO[skill].label}`}
                      style={{ '--level': `${value * 20}%` } as React.CSSProperties}
                      onChange={(e) => void setStrengths(member.id, { ...member.strengths, [skill]: Number(e.target.value) })}
                      // Touching a slider moves it at once. If the finger was only scrolling past, put it back.
                      onPointerDown={(e) => { e.currentTarget.dataset['before'] = String(value) }}
                      onPointerCancel={(e) => {
                        const before = Number(e.currentTarget.dataset['before'] ?? value)
                        if (before !== value) void setStrengths(member.id, { ...member.strengths, [skill]: before })
                      }}
                    />
                    <span>{value}</span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <label className="lead">
        <span><strong>Lead</strong><span className="muted">Splits up each request and writes the final answer</span></span>
        <select value={leadId ?? ''} onChange={(e) => void setLead(e.target.value || null)}>
          <option value="">Automatic (best at reasoning)</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>
      <label className="lead">
        <span>
          <strong>Check each other’s work</strong>
          <span className="muted">
            When an AI changes files, another one rated 3 or higher looks for mistakes and can send it back once. It’s
            slower, uses more tokens, and {members.length > 1 ? 'can still miss things.' : 'needs a second AI on your team.'}
          </span>
        </span>
        <input type="checkbox" role="switch" checked={checkWork} onChange={(e) => void setCheckWork(e.target.checked)} />
      </label>
    </div>
  )
}
