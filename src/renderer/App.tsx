import { PanelLeft, X } from 'lucide-react'
import { useEffect } from 'react'
import { Composer } from './components/Composer'
import { Conversation } from './components/Conversation'
import { Sidebar } from './components/Sidebar'
import { TaskPanel } from './components/TaskPanel'
import { TeamPanel } from './components/TeamPanel'
import { Water } from './components/Water'
import { Welcome } from './components/Welcome'
import { listenForProgress, useApp, useBusy } from './state'

export function App() {
  const { ready, settings, current, teamOpen, sidebarOpen, openTask, error, platform } = useApp()
  const { load, showTeam, showSidebar, showTask, dismissError } = useApp()
  const busy = useBusy()

  useEffect(() => {
    void load()
    return listenForProgress()
  }, [load])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (openTask) showTask(null)
      else if (teamOpen) showTeam(false)
      else if (sidebarOpen) showSidebar(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openTask, teamOpen, sidebarOpen, showTask, showTeam, showSidebar])

  const hasTeam = settings.members.length > 0
  return (
    <div className="app" data-platform={platform}>
      <Water flowing={busy} />
      <div className="drag-strip" />
      {ready && (
        <>
          <Sidebar />
          {sidebarOpen && <div className="scrim clear" onClick={() => showSidebar(false)} />}
          <main className="main" inert={teamOpen}>
            <button className="icon-button menu-button" onClick={() => showSidebar(true)} aria-label="Show conversations">
              <PanelLeft size={18} />
            </button>
            {current ? <Conversation key={current.id} conversation={current} /> : <Welcome />}
            {(hasTeam || current) && <Composer />}
          </main>
          <TaskPanel />
          {teamOpen && <TeamPanel />}
        </>
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button className="icon-button" onClick={dismissError} aria-label="Dismiss"><X size={16} /></button>
        </div>
      )}
    </div>
  )
}
