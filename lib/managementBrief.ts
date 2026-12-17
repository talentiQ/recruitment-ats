// lib/managementBrief.ts
// Pure logic for the management daily brief popup. No React, no Supabase.
import { formatShortDate } from './dailyMotivation'

export interface MgmtTeamRow { name: string; revenue: number; joinings: number; cvs: number; goal: number }
export interface DueList { count: number; value: number; names: string[] }

export interface MgmtInput {
  firstName: string
  nowMinutes: number
  workDayLabel: string
  dailyTarget: number
  dayOfMonth: number
  daysInMonth: number
  daysLeft: number
  // revenue
  revenueMtd: number
  joiningsMtd: number
  revenuePrev: number            // last month, same number of days
  joiningsPrev: number
  targetTotal: number
  // activity
  activeRecruiters: number
  cvsTotal: number
  zeroCvRecruiters: number
  interviewsToday: number
  nextInterviewTime: string | null
  offersMonth: number
  offersAcceptedMonth: number
  // pipeline
  expectedTotal: number          // accepted offers not yet joined
  dueThisMonth: DueList          // joining date from today to month end
  dueWeek: DueList               // joining date within next 7 days
  overdue: DueList               // joining date passed, candidate still "offer accepted"
  renegeCount: number
  revenueLost: number
  recruitersWithoutJoining: number
  topRecruiter: { name: string; revenue: number; joinings: number } | null
  staleCount: number
  teams: MgmtTeamRow[]
}

export interface MgmtTile { label: string; value: string; sub: string; tone: 'good' | 'warn' | 'neutral' }
export interface MgmtNudge { icon: string; text: string; tone: 'win' | 'push' | 'info' }
export interface MgmtBrief {
  greeting: string; headline: string; tiles: MgmtTile[]; nudges: MgmtNudge[]; teams: MgmtTeamRow[]
}

export const rupees = (n: number) => `Rs. ${Math.round(n).toLocaleString('en-IN')}`
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const list = (a: string[], max = 3) => (a.length <= max ? a.join(', ') : `${a.slice(0, max).join(', ')} +${a.length - max} more`)

export function buildManagementBrief(i: MgmtInput): MgmtBrief {
  const hasTarget = i.targetTotal > 0
  const pct = hasTarget ? Math.round((i.revenueMtd / i.targetTotal) * 100) : 0
  const paceOk = i.dayOfMonth >= 7                                  // too early to project before this
  const projected = paceOk ? (i.revenueMtd / i.dayOfMonth) * i.daysInMonth : 0
  const projPct = hasTarget && paceOk ? Math.round((projected / i.targetTotal) * 100) : 0
  const mom = i.revenuePrev > 0 ? Math.round(((i.revenueMtd - i.revenuePrev) / i.revenuePrev) * 100) : null
  const cvGoal = i.activeRecruiters * i.dailyTarget
  const cvOk = cvGoal > 0 && i.cvsTotal >= cvGoal
  const closeIfDue = i.revenueMtd + i.dueThisMonth.value
  const closePct = hasTarget ? Math.round((closeIfDue / i.targetTotal) * 100) : 0
  const accRate = i.offersMonth > 0 ? Math.round((i.offersAcceptedMonth / i.offersMonth) * 100) : null

  // ── Tiles ─────────────────────────────────────────────────────────────────
  const tiles: MgmtTile[] = [
    { label: 'Revenue (month)', value: rupees(i.revenueMtd), sub: hasTarget ? `${pct}% of ${rupees(i.targetTotal)} target` : plural(i.joiningsMtd, 'joining'), tone: hasTarget ? (pct >= 100 ? 'good' : 'neutral') : 'neutral' },
  ]
  if (paceOk && hasTarget) tiles.push({ label: 'Month-end pace', value: `${projPct}%`, sub: `${rupees(projected)} at current rate`, tone: projPct >= 100 ? 'good' : projPct >= 80 ? 'neutral' : 'warn' })
  if (mom !== null) tiles.push({ label: 'vs last month', value: `${mom >= 0 ? '+' : ''}${mom}%`, sub: `${rupees(i.revenuePrev)} by this date`, tone: mom >= 0 ? 'good' : 'warn' })
  tiles.push(
    { label: 'Accepted, yet to join', value: rupees(i.expectedTotal), sub: `${i.dueWeek.count} due in 7 days${i.overdue.count ? `, ${i.overdue.count} overdue` : ''}`, tone: i.overdue.count ? 'warn' : 'neutral' },
    { label: `CVs ${i.workDayLabel}`, value: `${i.cvsTotal} / ${cvGoal}`, sub: `${i.zeroCvRecruiters} of ${i.activeRecruiters} recruiters added none`, tone: cvOk ? 'good' : 'warn' },
    { label: 'Interviews today', value: String(i.interviewsToday), sub: i.interviewsToday && i.nextInterviewTime ? `next at ${i.nextInterviewTime}` : 'none pending', tone: 'neutral' },
  )

  // ── Insights ──────────────────────────────────────────────────────────────
  let win: MgmtNudge | null = null
  if (hasTarget && pct >= 100) win = { icon: '🏆', tone: 'win', text: `Company target achieved (${pct}%) with ${i.daysLeft} days still left.` }
  else if (mom !== null && mom >= 10) win = { icon: '📈', tone: 'win', text: `Revenue is ${mom}% ahead of last month at this date (${rupees(i.revenueMtd)} vs ${rupees(i.revenuePrev)}).` }
  else if (i.topRecruiter && i.topRecruiter.revenue > 0) win = { icon: '⭐', tone: 'win', text: `${i.topRecruiter.name} leads the month with ${rupees(i.topRecruiter.revenue)} from ${plural(i.topRecruiter.joinings, 'joining')}.` }

  const pushes: MgmtNudge[] = []
  if (i.overdue.count > 0) {
    pushes.push({ icon: '⚠️', tone: 'push', text: `${plural(i.overdue.count, 'joining')} past the expected date and still not marked joined (${rupees(i.overdue.value)}): ${list(i.overdue.names)}. Confirm joined or renege.` })
  }
  if (hasTarget && paceOk && projPct < 100) {
    const need = Math.max(0, i.targetTotal - i.revenueMtd)
    const due = i.dueThisMonth.value > 0 ? ` Joinings already confirmed for this month secure ${closePct}%, so the rest has to come from new offers.` : ''
    pushes.push({ icon: '🎯', tone: 'push', text: `At the current rate the month closes at ${projPct}% of target, ${rupees(need)} still to come in ${plural(i.daysLeft, 'day')}.${due}` })
  } else if (hasTarget && !paceOk && pct < 100 && i.dueThisMonth.value > 0) {
    pushes.push({ icon: '🎯', tone: 'info', text: `${rupees(i.dueThisMonth.value)} of joinings are due this month, which would take you to ${closePct}% of target.` })
  }
  if (i.dueWeek.count > 0) {
    pushes.push({ icon: '📅', tone: 'info', text: `${plural(i.dueWeek.count, 'joining')} due in the next 7 days (${rupees(i.dueWeek.value)}): ${list(i.dueWeek.names)}.` })
  }
  if (i.renegeCount > 0) {
    pushes.push({ icon: '💔', tone: 'push', text: `${plural(i.renegeCount, 'renege')} this month cost ${rupees(i.revenueLost)}.` })
  }
  const lag = i.teams.filter(t => t.goal > 0).sort((a, b) => a.cvs / a.goal - b.cvs / b.goal)[0]
  if (lag && lag.cvs < lag.goal && !cvOk) {
    pushes.push({ icon: '📄', tone: 'push', text: `${lag.name} was the slowest on sourcing: ${lag.cvs} of ${lag.goal} CVs ${i.workDayLabel}.` })
  }
  if (i.recruitersWithoutJoining > 0 && i.dayOfMonth >= 10) {
    pushes.push({ icon: '🧭', tone: 'push', text: `${i.recruitersWithoutJoining} of ${i.activeRecruiters} recruiters have no joining yet this month.` })
  }
  if (accRate !== null && accRate < 60 && i.offersMonth >= 3) {
    pushes.push({ icon: '📨', tone: 'push', text: `Only ${accRate}% of this month's offers are accepted (${i.offersAcceptedMonth} of ${i.offersMonth}).` })
  }
  if (i.staleCount > 0) {
    pushes.push({ icon: '⏳', tone: 'push', text: `${plural(i.staleCount, 'candidate')} across the company with no update for 7+ days.` })
  }

  const nudges = [...(win ? [win] : []), ...pushes].slice(0, 5)

  const hour = Math.floor(i.nowMinutes / 60)
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const teams = [...i.teams].sort((a, b) => b.revenue - a.revenue)

  return { greeting: `${part}, ${i.firstName}`, headline: 'Company pulse', tiles, nudges, teams }
}