import { APP_NAME, REPOSITORY, reportURL } from '@shared/brand'
import { useLens } from '../lens'
import { useApp } from '../state'

export function About() {
  const { version, system, settings, update, showAbout, setCheckForUpdates } = useApp()
  const lens = useLens<HTMLDivElement>({ radius: 26, rim: 26, bend: 44, blur: 6 })
  const link = (label: string, url: string) => <a className="link" href={url} target="_blank" rel="noreferrer">{label}</a>
  return (
    <div className="scrim top" onClick={() => showAbout(false)}>
      <div
        ref={lens} className="glass question about" role="dialog" aria-modal="true" aria-labelledby="about"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="about">{APP_NAME}</h2>
        <p>Version {version}<br />{system}</p>
        {update && <a className="button primary" href={update.url} target="_blank" rel="noreferrer">Get version {update.version}</a>}
        <label>
          <span>
            <strong>Tell me about new versions</strong>
            <span className="muted">Asks GitHub when the app opens, and once a day. Nothing about you or your conversations is sent.</span>
          </span>
          <input
            type="checkbox" role="switch" checked={settings.checkForUpdates}
            onChange={(event) => void setCheckForUpdates(event.target.checked)}
          />
        </label>
        <p className="fine">
          {link('Report a problem', reportURL(version, system))} · {link('Source code', REPOSITORY)} · {link('GPL v3 licence', `${REPOSITORY}/blob/main/LICENSE`)}
        </p>
        <button className="button" autoFocus onClick={() => showAbout(false)}>Close</button>
      </div>
    </div>
  )
}
