/** The app's name everywhere in the UI. When renaming, also change package.json and electron-builder.yml. */
export const APP_NAME = 'Tributary'
/** Must match appId in electron-builder.yml, or Windows won't show notifications. */
export const APP_ID = 'io.github.nimblebrisk.tributary'
export const TAGLINE = 'Many AIs, one answer.'

export const REPOSITORY = 'https://github.com/nimblebrisk/tributary'
export const RELEASES_API = 'https://api.github.com/repos/nimblebrisk/tributary/releases/latest'

/** Opens a new report with the version filled in. Error messages can contain names and folders, so those are left to the user. */
export const reportURL = (version: string, system: string): string =>
  `${REPOSITORY}/issues/new?${new URLSearchParams({ body: `What happened?\n\n\nWhat did you expect?\n\n\nVersion: ${version}\nSystem: ${system}\n\nPlease don’t include API keys or private conversations.` })}`
