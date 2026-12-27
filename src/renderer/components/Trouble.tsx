import { Component, type ReactNode } from 'react'
import { reportURL } from '@shared/brand'
import { useApp } from '../state'

/** Shown instead of the app when it can't carry on. Uses nothing that could fail the same way. */
export function Trouble({ message }: { message: string }) {
  const { version, system } = useApp.getState()
  return (
    <div className="trouble" role="alert">
      <h2>Something went wrong</h2>
      <p>Your conversations are saved. Reloading usually fixes this.</p>
      <div className="actions">
        <button className="button primary" onClick={() => location.reload()}>Reload</button>
        <a className="button" href={reportURL(version, system)} target="_blank" rel="noreferrer">Report a problem</a>
      </div>
      <details>
        <summary>Details</summary>
        <pre>{message}</pre>
      </details>
    </div>
  )
}

/** React removes the whole window's contents if drawing it fails, so this puts an explanation there. */
export class TroubleBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  override state: { message: string | null } = { message: null }

  static getDerivedStateFromError(error: unknown): { message: string } {
    return { message: error instanceof Error ? (error.stack ?? error.message) : String(error) }
  }

  override render(): ReactNode {
    return this.state.message === null ? this.props.children : <Trouble message={this.state.message} />
  }
}
