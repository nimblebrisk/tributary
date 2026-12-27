import { isAgent, isTiny, MEMBER_COLORS, suggestStrengths } from '@shared/providers'
import type { Connection, Member, ModelOption, Settings, Strengths } from '@shared/types'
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
    const strengths = isAgent(connection.kind) ? agentStrengths(model.id) : suggestStrengths(model.id)
    const best = DEMO_BEST[model.id]
    if (connection.kind === 'demo' && best) strengths[best] = 5
    members.push({
      id: `${connection.id}/${model.id}`, connectionId: connection.id, model: model.id, name: memberName(connection, model),
      color: nextColor(members), maxOutput: model.maxOutput, strengths
    })
  }
  return dropMissingLead({ ...settings, members })
}

/** Agents are made for coding, and take a while to start, so begin by sending them mostly that. */
function agentStrengths(model: string): Strengths {
  if (isTiny(model)) return suggestStrengths(model)
  return { ...suggestStrengths(model), coding: 5, reasoning: 3, quick: 1 }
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

const LOCAL_HOST = /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[^.]+$|.+\.local$)/

/** Checks a typed server address. Throws with a message for the user if it can't be used. */
export function checkServerURL(input: string, hasKey: boolean): string {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Enter a full server address, like http://localhost:1234/v1.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The server address must start with http:// or https://.')
  if (url.protocol === 'http:' && hasKey && !LOCAL_HOST.test(url.hostname)) {
    throw new Error('Use an https:// address for this server. Over http:// your API key could be read in transit.')
  }
  return url.toString()
}
