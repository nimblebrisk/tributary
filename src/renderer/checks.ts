import type { Check, Task } from '@shared/types'

/** A word or two for a task's card. */
export const CHECK_LABEL: Record<Check['status'], string> = {
  checking: 'Checking', fixing: 'Fixing', passed: 'Checked', fixed: 'Fixed after a check', concern: 'Has a concern', skipped: 'Not checked'
}

/** One sentence on how a task's check went. The problem and note are shown after it. */
export function describeCheck({ check, memberName: author }: Task): string {
  const checker = check?.memberName
  switch (check?.status) {
    case undefined: return ''
    case 'checking': return `${checker} is checking the file changes.`
    case 'fixing': return `${checker} found a problem, so ${author} is working on it.`
    case 'passed': return `${checker} checked the file changes and found no problems.`
    case 'fixed': return `${checker} found a problem, and ${author} fixed it.`
    case 'concern': return `${checker} found a problem that may still be there.`
    case 'skipped': return 'Nobody checked the file changes.'
  }
}

export const quoteProblem = ({ status, problem }: Check): string =>
  problem && `${status === 'fixed' ? 'It was: ' : ''}“${problem}”`
