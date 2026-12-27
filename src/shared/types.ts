import { z } from 'zod'

// ---------------------------------------------------------------- skills

export const SKILLS = ['coding', 'reasoning', 'math', 'writing', 'knowledge', 'quick'] as const
export const SkillSchema = z.enum(SKILLS)
export type Skill = z.infer<typeof SkillSchema>

export const SKILL_INFO: Record<Skill, { label: string; hint: string }> = {
  coding: { label: 'Coding', hint: 'Writing, fixing and explaining code' },
  reasoning: { label: 'Reasoning', hint: 'Analysis, planning, weighing options' },
  math: { label: 'Math', hint: 'Calculations, proofs, statistics' },
  writing: { label: 'Writing', hint: 'Drafting, editing, tone, creative work' },
  knowledge: { label: 'Knowledge', hint: 'Facts, explanations, summaries' },
  quick: { label: 'Quick jobs', hint: 'Small, simple steps where speed matters' }
}

/** 0 means "never give it this kind of work", 5 means "first choice". */
export const StrengthsSchema = z.record(SkillSchema, z.number().int().min(0).max(5))
export type Strengths = Record<Skill, number>

// ---------------------------------------------------------------- team

export const ProviderKindSchema = z.enum(['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'custom', 'opencode', 'kilo', 'agent', 'demo'])
export type ProviderKind = z.infer<typeof ProviderKindSchema>

/** One account or server the user has connected. API keys are never part of this. */
export const ConnectionSchema = z.object({
  id: z.string(),
  kind: ProviderKindSchema,
  label: z.string().min(1).max(60),
  baseURL: z.string(),
  /** How to start it, for agents the user added themselves. */
  command: z.string().optional()
})
export type Connection = z.infer<typeof ConnectionSchema>

/** One model on the team. */
export const MemberSchema = z.object({
  id: z.string(),
  connectionId: z.string(),
  model: z.string(),
  name: z.string().min(1).max(120),
  color: z.string(),
  maxOutput: z.number().int().positive().nullable(),
  /** Whether it can look at images. Missing if its provider doesn't say. */
  images: z.boolean().optional(),
  strengths: StrengthsSchema
})
export type Member = z.infer<typeof MemberSchema>

export const SettingsSchema = z.object({
  version: z.literal(1),
  connections: z.array(ConnectionSchema),
  members: z.array(MemberSchema),
  /** Who splits up requests and writes the final answer. null = pick automatically. */
  leadId: z.string().nullable(),
  maxParallel: z.number().int().min(1).max(8),
  /** Have a second member check each task that changes files. */
  checkWork: z.boolean().default(true),
  /** Dollars. Paid models stop for the rest of the month once this is reached. */
  monthlyLimit: z.number().positive().nullable().default(null),
  checkForUpdates: z.boolean().default(true)
})
export type Settings = z.infer<typeof SettingsSchema>

export const DEFAULT_SETTINGS: Settings = { version: 1, connections: [], members: [], leadId: null, maxParallel: 4, checkWork: true, monthlyLimit: null, checkForUpdates: true }

export interface ModelOption {
  id: string
  name: string
  maxOutput: number | null
  images?: boolean | undefined
}

// ---------------------------------------------------------------- conversations

/** One file the AIs changed. `before` is null for a new file. */
export const FileChangeSchema = z.object({ path: z.string(), before: z.string().nullable(), after: z.string() })
export type FileChange = z.infer<typeof FileChangeSchema>

/**
 * What has happened to a turn's file changes. "carried" means a later turn picked them up and
 * now offers them, together with its own.
 */
export const ChangesStatusSchema = z.enum(['proposed', 'applied', 'undone', 'discarded', 'carried'])
export type ChangesStatus = z.infer<typeof ChangesStatusSchema>

/** What a second member made of a task's file changes. */
export const CheckSchema = z.object({
  /** "concern" means the problem may still be there. "skipped" means nobody could check it. */
  status: z.enum(['checking', 'fixing', 'passed', 'fixed', 'concern', 'skipped']),
  /** Who checked it, or '' if nobody did. */
  memberName: z.string(),
  /** What the checker found wrong, or '' if nothing. */
  problem: z.string(),
  /** Why it was skipped, or why the problem wasn't settled. */
  note: z.string()
})
export type Check = z.infer<typeof CheckSchema>

/** A file sent along with a message. Its contents are stored separately, under its id. */
export const AttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['image', 'text'])
})
export type Attachment = z.infer<typeof AttachmentSchema>

// Fields with a default were added later. The default lets conversations saved without them still open.
export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  skill: SkillSchema,
  instructions: z.string(),
  dependsOn: z.array(z.string()),
  memberId: z.string().nullable(),
  memberName: z.string(),
  color: z.string(),
  /** Plain-language explanation of why this member got the task. */
  reason: z.string(),
  status: z.enum(['waiting', 'working', 'done', 'failed', 'skipped', 'stopped']),
  output: z.string(),
  error: z.string().nullable(),
  /** Members that tried first and could not finish. */
  handoffs: z.array(z.object({ memberName: z.string(), error: z.string() })),
  notes: z.array(z.string()),
  /** What it did with the attached folder, in order. */
  activity: z.array(z.string()).default([]),
  /** null if it changed no files, or checking is switched off. */
  check: CheckSchema.nullable().default(null)
})
export type Task = z.infer<typeof TaskSchema>

export const TurnSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  createdAt: z.number(),
  status: z.enum(['planning', 'working', 'merging', 'done', 'failed', 'stopped']),
  leadName: z.string(),
  tasks: z.array(TaskSchema),
  answer: z.string(),
  error: z.string().nullable(),
  notes: z.array(z.string()),
  tokens: z.object({ input: z.number(), output: z.number() }),
  /** Estimated dollars. `complete` is false if part of the cost isn't known. */
  cost: z.object({ dollars: z.number(), complete: z.boolean() }).nullable().default(null),
  /** The attached folder, if there was one. */
  folder: z.string().nullable().default(null),
  attachments: z.array(AttachmentSchema).default([]),
  changes: z.array(FileChangeSchema).default([]),
  changesStatus: ChangesStatusSchema.default('proposed')
})
export type Turn = z.infer<typeof TurnSchema>

export const ConversationSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** The folder attached for the next message. */
  folder: z.string().nullable().default(null),
  turns: z.array(TurnSchema)
})
export type Conversation = z.infer<typeof ConversationSchema>
export type ConversationSummary = Pick<Conversation, 'id' | 'title' | 'updatedAt'>
/** `excerpt` is the text around the match, or '' if the match is in the title. */
export interface SearchResult extends ConversationSummary { excerpt: string }

// ---------------------------------------------------------------- spending

export interface SpendingEntry {
  memberId: string
  name: string
  provider: string
  /** Estimated dollars, not counting requests with no known price. */
  cost: number
  input: number
  output: number
  /** Requests with no known price. */
  unpriced: number
}
export interface SpendingSummary {
  /** Such as "2026-12". */
  month: string
  total: number
  entries: SpendingEntry[]
}

export const isActive = (turn: Turn): boolean => ['planning', 'working', 'merging'].includes(turn.status)
