/**
 * Files the AIs may never read or change. Reading would send secrets to a provider, and
 * changing things like .git/hooks could make the computer run code later.
 */
const PRIVATE_FOLDERS = new Set(['.git', '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.password-store'])
const PRIVATE_FILES = [
  /^\.env(rc|\..+)?$/, /\.env$/, /\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|tfstate|tfvars)$/, /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^\.(npmrc|pypirc|netrc|pgpass|git-credentials|htpasswd)$/, /^(credentials|secrets?)(\.(json|ya?ml|toml|ini|txt|env))?$/,
  /^(service[-_]?account|client[-_]secret).*\.json$/, /^\.(dockercfg|vault-token|s3cfg)$/
]
const SAFE_EXAMPLES = /^(\.env\.(example|sample|template)|(example|sample|template)\.env)$/

/** `path` is relative to the attached folder, with forward slashes. */
export function isPrivate(path: string): boolean {
  // Windows treats ".env.", ".env " and ".env::$DATA" as the same file as ".env".
  const parts = path.toLowerCase().split('/').map((part) => part.replace(/(?<=.):.*$/, '').replace(/[. ]+$/, ''))
  const name = parts.at(-1) ?? ''
  if (parts.some((part) => PRIVATE_FOLDERS.has(part))) return true
  if (parts.at(-2) === '.docker' && name === 'config.json') return true // Holds sign-ins for image registries.
  return !SAFE_EXAMPLES.test(name) && PRIVATE_FILES.some((pattern) => pattern.test(name))
}

/** Folders that hold generated or downloaded files, which only bury the useful ones. */
export const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.next', '.gradle'])
