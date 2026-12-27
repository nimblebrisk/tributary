import { z } from 'zod'
import { SkillSchema } from '@shared/types'
import type { PlannedTask } from './route'

export const MAX_TASKS = 6

/** What the lead is asked to return. Every field is required, which strict JSON modes insist on. */
export const PlanSchema = z.object({
  tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      skill: SkillSchema,
      instructions: z.string(),
      dependsOn: z.array(z.string())
    })
  )
})

/** Finds the JSON object in a reply that may include reasoning tags, code fences or chatter. */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  try {
    return JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return undefined
  }
}

/** Turns the lead's reply into a plan that is safe to run, or null if it isn't usable. */
export function parsePlan(text: string): PlannedTask[] | null {
  const parsed = PlanSchema.safeParse(extractJson(text))
  if (!parsed.success) return null

  const tasks: PlannedTask[] = []
  const seen = new Set<string>()
  for (const task of parsed.data.tasks) {
    if (tasks.length === MAX_TASKS) break
    if (!task.id || seen.has(task.id) || !task.instructions.trim()) continue
    seen.add(task.id)
    tasks.push({ ...task, title: task.title.trim() || 'Untitled step' })
  }
  if (tasks.length === 0) return null

  for (const task of tasks) {
    task.dependsOn = [...new Set(task.dependsOn)].filter((id) => id !== task.id && seen.has(id))
  }
  return breakCycles(tasks)
}

/** Orders tasks so each comes after what it needs. Tasks stuck in a loop lose the links that form it. */
function breakCycles(tasks: PlannedTask[]): PlannedTask[] {
  const ordered: PlannedTask[] = []
  const placed = new Set<string>()
  const remaining = [...tasks]
  while (remaining.length > 0) {
    let index = remaining.findIndex((task) => task.dependsOn.every((id) => placed.has(id)))
    if (index === -1) {
      index = 0
      const stuck = remaining[0]!
      stuck.dependsOn = stuck.dependsOn.filter((id) => placed.has(id))
    }
    const [next] = remaining.splice(index, 1)
    placed.add(next!.id)
    ordered.push(next!)
  }
  return ordered
}
