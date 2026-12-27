import { z } from 'zod'
import { FileProblem } from '../files/folder'
import type { Tool } from './types'

/** Rounds of tool use allowed in one reply. After this the model must answer with what it has. */
export const MAX_STEPS = 40

/** Gathers text across the steps of one reply, keeping a blank line between steps. */
export class Reply {
  text = ''
  private startsStep = false

  constructor(private readonly onText: ((text: string) => void) | undefined) {}

  nextStep(): void {
    this.startsStep = this.text.trim() !== ''
  }

  add(piece: string): void {
    const text = this.startsStep ? `\n\n${piece}` : piece
    this.startsStep = false
    this.text += text
    this.onText?.(text)
  }
}

export function jsonSchema(tool: Tool): { type: 'object'; [key: string]: unknown } {
  const { $schema: _, ...schema } = z.toJSONSchema(tool.input)
  return { ...schema, type: 'object' }
}

/** Runs a tool a model asked for. Problems go back to the model as text, so it can correct itself. */
export async function runTool(tools: Tool[], name: string, input: unknown): Promise<{ text: string; failed: boolean }> {
  const tool = tools.find((candidate) => candidate.name === name)
  if (!tool) return { text: `There is no tool called "${name}".`, failed: true }
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) return { text: `That input isn't valid. ${z.prettifyError(parsed.error)}`, failed: true }
  try {
    return { text: await tool.run(parsed.data as never), failed: false }
  } catch (error) {
    return { text: error instanceof FileProblem ? error.message : 'That didn’t work because of a problem on this computer.', failed: true }
  }
}

/** Arguments that arrive as JSON text. Anything unreadable becomes undefined, which fails validation. */
export function parseArguments(text: string): unknown {
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
