import { BlockList, isIP } from 'node:net'
import { isAgent, MEMBER_COLORS } from '@shared/providers'
import { suggest } from '@shared/ratings'
import type { Connection, Member, ModelOption, Settings } from '@shared/types'
import { DEMO_BEST } from './providers/demo'

function nextColor(members: Member[]): string {
  const uses = (color: string): number => members.filter((member) => member.color === color).length
  return MEMBER_COLORS.toSorted((a, b) => uses(a) - uses(b))[0]!
}

/** Makes `models` the full set in use from one connection, keeping ratings for those already there. */
export function withModels(settings: Settings, connection: Connection, models: ModelOption[]): Settings {
  const wanted = new Set(models.map((model) => model.id))
  const members = settings.members.filter((m) => m.connectionId !== connection.id || wanted.has(m.model))
  for (const model of models) {
    if (members.some((m) => m.connectionId === connection.id && m.model === model.id)) continue
    const { strengths } = suggest(connection.kind, model.id)
    const best = DEMO_BEST[model.id]
    if (connection.kind === 'demo' && best) strengths[best] = 5
    members.push({
      id: `${connection.id}/${model.id}`, connectionId: connection.id, model: model.id, name: memberName(connection, model),
      color: nextColor(members), maxOutput: model.maxOutput, images: model.images, strengths
    })
  }
  return dropMissingLead({ ...settings, members })
}

/** Agents list models as "Provider / Model". Show who is running it instead. */
function memberName({ kind, label }: Connection, { name }: ModelOption): string {
  if (!isAgent(kind) || name === label) return name
  return `${label}: ${name.replace(/^[^/]+\/\s*/, '')}`.slice(0, 120)
}

export function withoutConnection(settings: Settings, connectionId: string): Settings {
  return dropMissingLead({
    ...settings,
    connections: settings.connections.filter((c) => c.id !== connectionId),
    members: settings.members.filter((m) => m.connectionId !== connectionId)
  })
}

function dropMissingLead(settings: Settings): Settings {
  return settings.members.some((m) => m.id === settings.leadId) ? settings : { ...settings, leadId: null }
}

/** Addresses that can only be on this computer or its own network. */
const LOCAL_ADDRESSES = new BlockList()
for (const [network, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]] as const) {
  LOCAL_ADDRESSES.addSubnet(network, bits, 'ipv4')
}
for (const [network, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) LOCAL_ADDRESSES.addSubnet(network, bits, 'ipv6')

/** `host` comes from a parsed URL, which has already turned odd spellings of an address into the usual one. */
export function isLocalHost(host: string): boolean {
  const address = host.replace(/^\[|\]$/g, '')
  const version = isIP(address)
  if (version > 0) return LOCAL_ADDRESSES.check(address, version === 6 ? 'ipv6' : 'ipv4')
  // A name without dots, or ending in one of these, never leads to the internet.
  return !host.includes('.') || /\.(local|localhost)$/.test(host)
}

/** Checks a typed server address. Throws with a message for the user if it can't be used. */
export function checkServerURL(input: string, hasKey: boolean): string {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Enter a full server address, like http://localhost:1234/v1.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The server address must start with http:// or https://.')
  if (url.protocol === 'http:' && hasKey && !isLocalHost(url.hostname)) {
    throw new Error('Use an https:// address for this server. Over http:// your API key could be read in transit.')
  }
  return url.toString()
}
