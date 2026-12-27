import { Pencil, Plus, Search, Trash2, Users, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { APP_NAME } from '@shared/brand'
import type { ConversationSummary, SearchResult } from '@shared/types'
import { useLens } from '../lens'
import { useGlide, useMarker } from '../motion'
import { unwrap, useApp } from '../state'

export function Sidebar() {
  const { conversations, current, settings, sidebarOpen, version, update } = useApp()
  const { newConversation, showTeam, showAbout } = useApp()
  const [search, setSearch] = useState('')
  const results = useSearch(search)
  const lens = useLens<HTMLElement>({ radius: 26, rim: 30, bend: 46, blur: 1.6 })
  const list = useRef<HTMLUListElement>(null)
  const shown = results ?? conversations
  useGlide(list, shown)
  useMarker(list, '[data-current=true]', shown, current?.id)

  return (
    <nav ref={lens} className="glass sidebar" data-open={sidebarOpen} aria-label="Conversations">
      <header>
        <h1>{APP_NAME}</h1>
        <button className="icon-button" onClick={newConversation} aria-label="New conversation" title="New conversation">
          <Plus size={18} />
        </button>
      </header>
      {conversations.length > 0 && <SearchBox value={search} onChange={setSearch} />}
      <ul ref={list} className="conversations marked">
        {shown.map((conversation) => <Entry key={conversation.id} conversation={conversation} />)}
        {conversations.length === 0 && <li className="hint">Your conversations will be listed here.</li>}
        {results?.length === 0 && <li className="hint">Nothing matches “{search.trim()}”.</li>}
      </ul>
      <button className="team-button" onClick={() => showTeam(true)}>
        <Users size={17} />
        <span>Team</span>
        <span className="dots">
          {settings.members.slice(0, 6).map((m) => <i key={m.id} style={{ background: m.color }} title={m.name} />)}
        </span>
      </button>
      {update && <a className="update" href={update.url} target="_blank" rel="noreferrer">Get version {update.version}</a>}
      <button className="version" onClick={() => showAbout(true)} title={`About ${APP_NAME}`}>Version {version}</button>
    </nav>
  )
}

/** Matching conversations, or null when not searching. Until new results arrive, the last ones stay. */
function useSearch(search: string): SearchResult[] | null {
  const { conversations, attempt } = useApp()
  const [results, setResults] = useState<SearchResult[] | null>(null)
  const query = search.trim()
  useEffect(() => {
    if (!query) {
      setResults(null)
      return
    }
    let current = true
    const timer = setTimeout(() => void attempt(async () => {
      const found = await unwrap(window.app.searchConversations(query))
      if (current) setResults(found)
    }), 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [query, conversations, attempt])
  return query ? results : null
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const showSidebar = useApp((s) => s.showSidebar)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'f' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      event.preventDefault()
      showSidebar(true)
      // In a narrow window, the sidebar can't take focus until it starts to show.
      requestAnimationFrame(() => input.current?.select())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showSidebar])
  return (
    <div className="search">
      <Search size={14} />
      <input
        ref={input} value={value} placeholder="Search" aria-label="Search conversations"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !value) return
          event.stopPropagation()
          onChange('')
        }}
      />
      {value && <button onClick={() => onChange('')} aria-label="Clear search"><X size={13} /></button>}
    </div>
  )
}

function Entry({ conversation }: { conversation: ConversationSummary | SearchResult }) {
  const { id, title } = conversation
  const { open, remove, rename, ask } = useApp()
  const isCurrent = useApp((s) => s.current?.id === id)
  const progress = useApp((s) => s.progress[id])
  const [renaming, setRenaming] = useState(false)

  if (renaming) {
    return (
      <li data-id={id} data-current={isCurrent}>
        <RenameBox
          title={title}
          onDone={(next) => {
            setRenaming(false)
            if (next && next !== title) void rename(id, next)
          }}
        />
      </li>
    )
  }
  return (
    <li data-id={id} data-current={isCurrent}>
      <button className="conversation-link" onClick={() => void open(id)} onDoubleClick={() => setRenaming(true)}>
        <span>{title}</span>
        {'excerpt' in conversation && conversation.excerpt && <small>{conversation.excerpt}</small>}
      </button>
      {progress && <i className="progress" data-status={progress} role="img" aria-label={progress === 'working' ? 'Being answered' : 'New answer'} />}
      <button className="icon-button remove" aria-label={`Rename “${title}”`} title="Rename" onClick={() => setRenaming(true)}>
        <Pencil size={13} />
      </button>
      <button
        className="icon-button remove" aria-label={`Delete “${title}”`} title="Delete"
        onClick={() => {
          void ask({ title: `Delete “${title}”?`, detail: 'This can’t be undone.', action: 'Delete' })
            .then((agreed) => { if (agreed) void remove(id) })
        }}
      >
        <Trash2 size={14} />
      </button>
    </li>
  )
}

/** Calls `onDone` with the new title, or null if it was cancelled. */
function RenameBox({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [text, setText] = useState(title)
  // Closing the box also takes focus away from it, which mustn't count as a second answer.
  const finished = useRef(false)
  const finish = (next: string | null): void => {
    if (!finished.current) onDone(next)
    finished.current = true
  }
  return (
    <input
      className="rename" autoFocus value={text} maxLength={120} aria-label="New name"
      onFocus={(event) => event.target.select()}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => finish(text.trim())}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') finish(text.trim())
        if (event.key === 'Escape') {
          event.stopPropagation()
          finish(null)
        }
      }}
    />
  )
}
