import { setTimeout as sleep } from 'node:timers/promises'
import type { ModelOption, Skill } from '@shared/types'
import { runTool } from './steps'
import type { GenerateRequest, GenerateResult, Provider } from './types'

/** What each simulated member is best at, so the demo shows work going to different places. */
export const DEMO_BEST: Record<string, Skill> = { 'demo-coder': 'coding', 'demo-writer': 'writing', 'demo-thinker': 'reasoning' }

/** Lets people see how the app works before adding a key. Nothing here calls a real AI. */
export const DEMO_MODELS: ModelOption[] = [
  { id: 'demo-coder', name: 'Demo Coder', maxOutput: null },
  { id: 'demo-writer', name: 'Demo Writer', maxOutput: null },
  { id: 'demo-thinker', name: 'Demo Thinker', maxOutput: null }
]

const PLAN = {
  tasks: [
    { id: 'outline', title: 'Weigh the options', skill: 'reasoning', instructions: 'Think through the request and outline an approach.', dependsOn: [] },
    { id: 'build', title: 'Build an example', skill: 'coding', instructions: 'Write a short code example.', dependsOn: [] },
    { id: 'polish', title: 'Write it up', skill: 'writing', instructions: 'Turn the outline and example into clear prose.', dependsOn: ['outline', 'build'] }
  ]
}

const VERDICT = { review: 'This is a simulated check.', verdict: 'good', problem: '' }

const REPLIES: Record<string, string> = {
  'demo-coder':
    'This is simulated output from the demo team.\n\n```ts\nfunction pick(task: Task, team: Member[]) {\n  return team.toSorted((a, b) => b.strengths[task.skill] - a.strengths[task.skill])[0]\n}\n```\n\nWith a real AI connected, its actual work would stream in here.',
  'demo-writer':
    'This is simulated output from the demo team. With a real AI connected, the draft would appear here as it is written, using the results of the earlier steps.',
  'demo-thinker':
    'This is simulated output from the demo team. With a real AI connected, this step would lay out the options, weigh them against each other, and pass a recommendation to the next step.'
}

const ANSWER = `**This is a simulated answer.** No AI was contacted, but the steps above ran the way they will with a real team:

1. The lead split your request into three steps.
2. Each step went to whoever is rated best for that kind of work.
3. Two steps ran at the same time. The third waited for both.
4. The lead combined the results into this answer.

Open **Team** to connect a real AI and replace the demo.`

const DEMO_FILE = `# Written by the demo team

This file shows how changes work. It is only a draft until you choose "Save to folder",
and you can undo it afterwards.
`

export class DemoProvider implements Provider {
  constructor(private readonly delay = 28) {}

  async listModels(): Promise<ModelOption[]> {
    return DEMO_MODELS
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (request.schema) {
      await sleep(this.delay * 30, undefined, { signal: request.signal })
      const reply = request.schema.name === 'plan' ? PLAN : VERDICT
      return { text: JSON.stringify(reply), tokens: { input: 0, output: 0 }, truncated: false }
    }
    if (request.tools && request.model === 'demo-coder') {
      // Go through the real draft, so reviewing and saving can be tried without an AI.
      await runTool(request.tools, 'list_files', { folder: '' })
      await sleep(this.delay * 30, undefined, { signal: request.signal })
      await runTool(request.tools, 'write_file', { path: 'tributary-demo.md', content: DEMO_FILE })
    }
    const merging = request.system.includes('final answer')
    const text = merging ? ANSWER : (REPLIES[request.model] ?? ANSWER)
    for (const word of text.split(/(?<=\s)/)) {
      await sleep(this.delay, undefined, { signal: request.signal })
      request.onText?.(word)
    }
    return { text, tokens: { input: 0, output: 0 }, truncated: false }
  }
}
