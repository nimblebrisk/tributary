import type { Member } from '@shared/types'
import { ProviderError } from '../providers/types'

const REST_MS = 2 * 60_000

/** Remembers who just had a problem that takes a while to pass, so work goes to someone else first. */
export class Resting {
  private readonly until = new Map<string, number>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Problems such as a wrong key are left out: they fail at once, and may have just been fixed. */
  note(member: Member, error: unknown): void {
    if (error instanceof ProviderError && ['rate', 'offline', 'other'].includes(error.kind)) this.until.set(member.id, this.now() + REST_MS)
  }

  clear(member: Member): void {
    this.until.delete(member.id)
  }

  has(member: Member): boolean {
    return (this.until.get(member.id) ?? 0) > this.now()
  }

  /** The same members, with anyone resting moved to the end. */
  last(members: Member[]): Member[] {
    return [...members.filter((member) => !this.has(member)), ...members.filter((member) => this.has(member))]
  }
}
