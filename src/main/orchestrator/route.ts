import { SKILL_INFO, type Member, type Skill, type Task } from '@shared/types'

export interface PlannedTask {
  id: string
  title: string
  skill: Skill
  instructions: string
  dependsOn: string[]
}

/** Best first. Equal ratings go to whoever has less to do, so work spreads across the team. */
export function rank(skill: Skill, members: Member[], load: Map<string, number>): Member[] {
  const willing = members.filter((member) => member.strengths[skill] > 0)
  return (willing.length > 0 ? willing : members).toSorted(
    (a, b) => b.strengths[skill] - a.strengths[skill] || (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0)
  )
}

/** `among` describes who was considered, if it wasn't the whole team, such as " who can look at images". */
function explain(skill: Skill, chosen: Member, members: Member[], among: string): string {
  const label = SKILL_INFO[skill].label.toLowerCase()
  const score = chosen.strengths[skill]
  if (members.length === 1) return `The only one on your team${among}.`
  if (score === 0) return `Nobody on your team${among} is rated for ${label}, so this went to whoever was free.`
  const tied = members.filter((member) => member.strengths[skill] === score).length > 1
  return tied
    ? `Tied for best on your team${among} at ${label} (${score}/5), with the lightest load.`
    : `Best on your team${among} at ${label} (${score}/5).`
}

export function assign(planned: PlannedTask[], members: Member[], among = ''): Task[] {
  const load = new Map<string, number>()
  return planned.map((task) => {
    const chosen = rank(task.skill, members, load)[0]
    if (!chosen) throw new Error('The team is empty.')
    load.set(chosen.id, (load.get(chosen.id) ?? 0) + 1)
    return {
      ...task,
      memberId: chosen.id, memberName: chosen.name, color: chosen.color,
      reason: explain(task.skill, chosen, members, among),
      status: 'waiting', output: '', error: null, handoffs: [], notes: [], activity: [], check: null
    }
  })
}

/** The user's pick, or whoever is rated highest for reasoning. */
export function chooseLead(members: Member[], leadId: string | null): Member | undefined {
  return members.find((member) => member.id === leadId) ?? rank('reasoning', members, new Map())[0]
}
