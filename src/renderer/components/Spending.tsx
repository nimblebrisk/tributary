import { useEffect, useState } from 'react'
import { APP_NAME } from '@shared/brand'
import { formatCost, isFree, priceOf, PRICES_DATE } from '@shared/prices'
import type { SpendingSummary } from '@shared/types'
import { unwrap, useApp } from '../state'

const priceDate = new Date(PRICES_DATE).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const perMillion = (dollars: number): string => `$${dollars.toFixed(3).replace(/\.000$|0$/, '')}`

/** The "Spending" tab of the team panel. */
export function Spending() {
  const { settings, attempt } = useApp()
  const answering = useApp((s) => Object.values(s.progress).filter((status) => status === 'working').length)
  const [summary, setSummary] = useState<SpendingSummary | null>(null)
  useEffect(() => {
    void attempt(async () => setSummary(await unwrap(window.app.getSpending())))
  }, [attempt, answering])

  if (!summary) return <div className="tab-page" />
  const { total, entries } = summary
  const limit = settings.monthlyLimit
  const [year, month] = summary.month.split('-').map(Number)
  const monthName = new Date(year!, month! - 1).toLocaleDateString('en', { month: 'long' })

  // Everyone on the team, then anyone else who has cost something this month.
  const team = settings.members.map((member) => {
    const connection = settings.connections.find((c) => c.id === member.connectionId)
    const price = connection ? priceOf(connection.kind, member.model) : null
    return { id: member.id, name: member.name, color: member.color, price, used: entries.find((entry) => entry.memberId === member.id) }
  })
  const past = entries.filter((entry) => !team.some(({ id }) => id === entry.memberId))
    .map((entry) => ({ id: entry.memberId, name: entry.name, color: 'var(--line)', price: undefined, used: entry }))
  const rows = [...team, ...past].toSorted((a, b) => (b.used?.cost ?? 0) - (a.used?.cost ?? 0))
  const unknown = rows.filter(({ price, used }) => price === null || (used?.unpriced ?? 0) > 0)

  return (
    <div className="tab-page spending">
      <div className="spent">
        <span className="muted">Spent in {monthName}, estimated</span>
        <strong>{formatCost(total)}</strong>
        {limit !== null && (
          <>
            <div
              className="meter" role="meter" aria-label="Part of your limit used" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(total, limit)}
              data-full={total >= limit || undefined}
            >
              <i style={{ width: `${Math.min(100, (total / limit) * 100)}%` }} />
            </div>
            <span className="muted">
              {total >= limit
                ? `You’ve reached your ${formatCost(limit)} limit. Only free AIs will work until next month, or until you raise it.`
                : `${formatCost(limit - total)} left of your ${formatCost(limit)} limit`}
            </span>
          </>
        )}
      </div>
      <Limit />
      {rows.length > 0 && (
        <ul className="costs">
          {rows.map(({ id, name, color, price, used }) => (
            <li key={id}>
              <i style={{ background: color }} />
              <span>
                <strong>{name}</strong>
                <small>
                  {price === undefined ? 'No longer on your team'
                    : price === null ? 'Cost unknown'
                    : isFree(price) ? 'Free'
                    : `${perMillion(price.input)} in and ${perMillion(price.output)} out per million tokens`}
                </small>
              </span>
              <span>
                {used && used.cost > 0 ? formatCost(used.cost) : used && used.unpriced > 0 ? 'Unknown' : formatCost(0)}
                {used && used.input + used.output > 0 && <small>{(used.input + used.output).toLocaleString()} tokens</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted fine">
        {unknown.length > 0 && `Work done by ${unknown.map(({ name }) => name).join(', ')} isn’t fully counted here or towards your limit, because the cost isn’t known. `}
        These are estimates from prices published on {priceDate}, unless a provider reports its own. The bill from your
        provider is what counts. This covers only what {APP_NAME} has used, not other apps with the same key.
      </p>
    </div>
  )
}

function Limit() {
  const { settings, setMonthlyLimit } = useApp()
  const limit = settings.monthlyLimit
  const [text, setText] = useState(limit?.toFixed(2) ?? '')
  const [problem, setProblem] = useState(false)
  const save = (): void => {
    const typed = text.trim().replace(/^\$/, '').replace(/^(\d+),(\d{1,2})$/, '$1.$2') // Many countries write 5,50.
    const dollars = typed === '' ? null : Number(typed)
    const isValid = dollars === null || (dollars >= 0.01 && dollars <= 1_000_000)
    setProblem(!isValid)
    if (!isValid) return
    const rounded = dollars === null ? null : Math.round(dollars * 100) / 100
    setText(rounded?.toFixed(2) ?? '')
    if (rounded !== limit) void setMonthlyLimit(rounded)
  }
  return (
    <label className="lead">
      <span>
        <strong>Monthly limit</strong>
        <span className="muted">
          {problem
            ? <span className="problem">Enter an amount in dollars, like 10 or 2.50.</span>
            : 'Paid AIs stop when you reach it. Answers already being written can take you slightly over. Leave it empty for no limit.'}
        </span>
      </span>
      <span className="amount">
        $<input
          inputMode="decimal" value={text} placeholder="None" aria-label="Monthly limit in dollars" aria-invalid={problem}
          onChange={(event) => setText(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => { if (event.key === 'Enter') save() }}
        />
      </span>
    </label>
  )
}
