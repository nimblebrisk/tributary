import { Plus, Trash2, Users } from 'lucide-react'
import { useRef } from 'react'
import { APP_NAME } from '@shared/brand'
import { useLens } from '../lens'
import { useGlide, useMarker } from '../motion'
import { useApp } from '../state'

export function Sidebar() {
  const { conversations, current, settings, sidebarOpen } = useApp()
  const { newConversation, open, remove, showTeam, ask } = useApp()
  const lens = useLens<HTMLElement>({ radius: 26, rim: 30, bend: 46, blur: 1.6 })
  const list = useRef<HTMLUListElement>(null)
  useGlide(list, conversations)
  useMarker(list, '[data-current=true]', conversations, current?.id)

  return (
    <nav ref={lens} className="glass sidebar" data-open={sidebarOpen} aria-label="Conversations">
      <header>
        <h1>{APP_NAME}</h1>
        <button className="icon-button" onClick={newConversation} aria-label="New conversation" title="New conversation">
          <Plus size={18} />
        </button>
      </header>
      <ul ref={list} className="conversations marked">
        {conversations.map((conversation) => (
          <li key={conversation.id} data-id={conversation.id} data-current={conversation.id === current?.id}>
            <button className="conversation-link" onClick={() => void open(conversation.id)}>{conversation.title}</button>
            <button
              className="icon-button remove"
              aria-label={`Delete “${conversation.title}”`}
              onClick={() => {
                void ask({ title: `Delete “${conversation.title}”?`, detail: 'This can’t be undone.', action: 'Delete' })
                  .then((agreed) => { if (agreed) void remove(conversation.id) })
              }}
            >
              <Trash2 size={14} />
            </button>
          </li>
        ))}
        {conversations.length === 0 && <li className="hint">Your conversations will be listed here.</li>}
      </ul>
      <button className="team-button" onClick={() => showTeam(true)}>
        <Users size={17} />
        <span>Team</span>
        <span className="dots">
          {settings.members.slice(0, 6).map((m) => <i key={m.id} style={{ background: m.color }} title={m.name} />)}
        </span>
      </button>
    </nav>
  )
}
