import { z } from 'zod'
import type { Tool } from '../providers/types'
import type { Draft } from './draft'

const tool = <T>(name: string, description: string, input: z.ZodType<T>, run: (input: T) => Promise<string>): Tool =>
  ({ name, description, input, run: run as Tool['run'] })

/**
 * What an AI can do with the attached folder. There is deliberately no way to delete files,
 * run commands or reach the network. Every field is required, because strict modes insist on it.
 */
export function fileTools(draft: Draft, task: string, onActivity: (text: string) => void): Tool[] {
  return [
    tool('list_files', 'List the files in the attached folder.',
      z.object({ folder: z.string().describe('A subfolder to list, or "" for everything') }),
      async ({ folder }) => {
        const result = await draft.list(folder)
        onActivity(['', '.', './', '/'].includes(folder) ? 'Looked through the files' : `Looked through ${folder}`)
        return result
      }),
    tool('read_file', 'Read a text file. Long files come in parts.',
      z.object({ path: z.string(), from_line: z.number().int().describe('Line to start from. Use 1 for the beginning') }),
      async ({ path, from_line }) => {
        const result = await draft.read(path, from_line, task)
        onActivity(`Read ${path}`)
        return result
      }),
    tool('search_files', 'Find lines containing some text, in every file. Ignores upper and lower case.',
      z.object({ text: z.string() }),
      async ({ text }) => {
        const result = await draft.search(text)
        onActivity(`Searched for “${text}”`)
        return result
      }),
    tool('edit_file', 'Change part of a file by replacing old_text with new_text. old_text must match exactly and appear only once.',
      z.object({ path: z.string(), old_text: z.string(), new_text: z.string() }),
      async ({ path, old_text, new_text }) => {
        const result = await draft.edit(path, old_text, new_text, task)
        onActivity(`Edited ${path}`)
        return result
      }),
    tool('write_file', 'Create a file, or replace everything in one you have read in full. To change part of a file, use edit_file.',
      z.object({ path: z.string(), content: z.string() }),
      async ({ path, content }) => {
        const result = await draft.write(path, content, task)
        onActivity(`Wrote ${path}`)
        return result
      })
  ]
}
