import { z } from 'zod'
import { rank } from './route'
import { extractJson } from './plan'
import { SKILL_INFO, type Member, type Skill } from '@shared/types'

/**
 * What a checker is asked to return. `review` comes first so that it thinks before deciding.
 * Every field is required, which strict JSON modes insist on.
 */
export const VerdictSchema = z.object({ review: z.string(), verdict: z.enum(['good', 'problem']), problem: z.string() })

/** The problem a checker found, '' if it found none, or null if its reply can't be understood. */
export function parseVerdict(text: string): string | null {
  const parsed = VerdictSchema.safeParse(extractJson(text))
  const { review, verdict, problem } = parsed.success ? parsed.data : looseVerdict(text)
  if (verdict === 'good') return ''
  return verdict === 'problem' ? problem.trim() || review.trim() || null : null
}

/** Models that quote code often forget to escape the quotes, which breaks the JSON but not the meaning. */
function looseVerdict(text: string): { review: string; verdict: string | undefined; problem: string } {
  const reply = text.replace(/<think>[\s\S]*?<\/think>/g, '')
  const verdicts = [...reply.matchAll(/"verdict"\s*:\s*"(good|problem)"/g)]
  const problem = /"problem"\s*:\s*"([\s\S]*)"\s*\}/.exec(reply)?.[1] ?? ''
  // More than one verdict isn't a clear one.
  return { review: '', verdict: verdicts.length === 1 ? verdicts[0]![1] : undefined, problem: problem.replaceAll('\\"', '"').replaceAll('\\n', '\n') }
}

/** Weak models approve almost anything, which is worse than no check, because it looks like one. */
const MIN_RATING = 3

/** Who could check this member's work, best first. Nobody checks their own. */
export function checkersFor(skill: Skill, author: Member, members: Member[], load: Map<string, number>): Member[] {
  const others = members.filter((member) => member.id !== author.id && member.strengths[skill] >= MIN_RATING)
  return others.length > 0 ? rank(skill, others, load) : []
}

export const noCheckerNote = (skill: Skill, members: Member[]): string =>
  members.length === 1
    ? 'Checking needs a second AI on your team.'
    : `Nobody else on your team is rated ${MIN_RATING} or higher for ${SKILL_INFO[skill].label.toLowerCase()}.`
