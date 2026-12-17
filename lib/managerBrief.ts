// lib/managerBrief.ts
// Pure logic for the Team Leader / Sr. TL daily brief popup. No React, no Supabase.
import { monthBounds, formatShortDate } from './dailyMotivation'

export interface BriefMember { id: string; name: string; groupId: string }   // recruiter
export interface BriefGroup { id: string; name: string }                    // TL (for Sr.TL) or recruiter (for TL)
export interface BriefJoining { recruiterId: string; name: string; date: string; revenue: number }

export interface BriefInput {
  firstName: string
  role: 'team_leader' | 'sr_team_leader'
  todayYmd: string
  nowMinutes: number
  workDayLabel: string                      // "yesterday" | "on Saturday"
  dailyTarget: number                       // per recruiter
  members: BriefMember[]                    // all recruiters in scope
  groups: BriefGroup[]                      // rows shown in the table
  cvsByMember: Record<string, number>       // CVs added on last working day
  interviewsByMember: Record<string, number> // upcoming interviews today
  nextInterviewTime: string | null
  offersPending: number
  offersThisMonth: number
  joinings: BriefJoining[]                  // this month
  lastJoining: { name: string; date: string } | null
  targetByMember: Record<string, number>    // monthly_target, only non-null
  daysLeft: number
  dayOfMonth: number
  staleCount: number
}

export interface Tile { label: string; value: string; sub: string; tone: 'good' | 'warn' | 'neutral' }
export interface Row { name: string; cvs: number; goal: number; interviews: number; joinings: number; pct: number | null }
export interface Nudge { icon: string; text: string; tone: 'win' | 'push' | 'info' }
export interface Brief {
  greeting: string; headline: string; tiles: Tile[]; rows: Row[]; nudges: Nudge[]
  pct: number; hasTarget: boolean; teamLabel: string
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const rupees = (n: number) => `Rs. ${Math.round(n).toLocaleString('en-IN')}`
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)
const names = (list: string[], max = 3) =>
  list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} +${list.length - max} more`
const first = (n: string) => n.split(' ')[0]

export function buildBrief(i: BriefInput): Brief {
  const memberIds = i.members.map(m => m.id)
  const headcount = memberIds.length
  const teamGoal = headcount * i.dailyTarget
  const cvs = sum(memberIds.map(id => i.cvsByMember[id] || 0))
  const interviews = sum(memberIds.map(id => i.interviewsByMember[id] || 0))
  const revenue = sum(i.joinings.map(j => j.revenue))
  // targetByMember covers everyone in scope (TLs too), same as the Sr.TL dashboard's TEAM TOTAL
  const target = sum(Object.values(i.targetByMember))
  const hasTarget = target > 0
  const pct = hasTarget ? Math.round((revenue / target) * 100) : 0

  // Per-recruiter shortfalls
  const below = i.members.filter(m => (i.cvsByMember[m.id] || 0) < i.dailyTarget)
  const zero = i.members.filter(m => (i.cvsByMember[m.id] || 0) === 0)
  const zeroNames = zero.map(m => first(m.name))
  const lowNames = below.filter(m => (i.cvsByMember[m.id] || 0) > 0).map(m => first(m.name))

  // ── Tiles ───────────────────────────────────────────────────────────────
  const cvOk = teamGoal > 0 && cvs >= teamGoal
  const tiles: Tile[] = [
    { label: `CVs ${i.workDayLabel}`, value: `${cvs} / ${teamGoal}`, sub: `${headcount - below.length} of ${headcount} hit ${i.dailyTarget}`, tone: cvOk ? 'good' : 'warn' },
    { label: 'Interviews today', value: String(interviews), sub: interviews && i.nextInterviewTime ? `next at ${i.nextInterviewTime}` : 'none pending', tone: 'neutral' },
    { label: 'Offers', value: String(i.offersThisMonth), sub: `${i.offersPending} awaiting response`, tone: i.offersThisMonth > 0 ? 'good' : 'warn' },
    { label: 'Joinings (month)', value: String(i.joinings.length), sub: i.lastJoining ? `last: ${first(i.lastJoining.name)}, ${formatShortDate(i.lastJoining.date)}` : 'none yet', tone: i.joinings.length > 0 ? 'good' : 'warn' },
  ]
  if (hasTarget) tiles.push({ label: 'Target', value: `${pct}%`, sub: `${rupees(revenue)} of ${rupees(target)}`, tone: pct >= 100 ? 'good' : pct >= 60 ? 'neutral' : 'warn' })

  // ── Rows ────────────────────────────────────────────────────────────────
  const rows: Row[] = i.groups.map(g => {
    const ms = i.members.filter(m => m.groupId === g.id)
    const ids = Array.from(new Set([...ms.map(m => m.id), g.id]))   // the TL's own numbers count in the TL's row
    const t = sum(ids.map(id => i.targetByMember[id] || 0))
    const rev = sum(i.joinings.filter(j => ids.includes(j.recruiterId)).map(j => j.revenue))
    return {
      name: g.name,
      cvs: sum(ms.map(m => i.cvsByMember[m.id] || 0)),
      goal: ms.length * i.dailyTarget,
      interviews: sum(ids.map(id => i.interviewsByMember[id] || 0)),
      joinings: i.joinings.filter(j => ids.includes(j.recruiterId)).length,
      pct: t > 0 ? Math.round((rev / t) * 100) : null,
    }
  }).sort((a, b) => b.cvs - a.cvs)

  // ── Nudges (max 4): one win first, then pushes by priority ──────────────
  let win: Nudge | null = null
  if (hasTarget && pct >= 100) win = { icon: '⭐', tone: 'win', text: `Team is at ${pct}% of the monthly target. Push for 150% to move into Achiever territory.` }
  else if (cvOk) win = { icon: '✅', tone: 'win', text: `Team added ${cvs} CVs ${i.workDayLabel}, above the goal of ${teamGoal}.` }
  else if (i.joinings.length > 0) win = { icon: '🎉', tone: 'win', text: `${plural(i.joinings.length, 'joining')} this month so far.` }

  const pushes: Nudge[] = []
  if (headcount > 0 && !cvOk) {
    let who = ''
    if (zeroNames.length) who += ` No CVs from ${names(zeroNames)}.`
    if (lowNames.length) who += ` Below ${i.dailyTarget}: ${names(lowNames)}.`
    pushes.push({ icon: '📄', tone: 'push', text: `Team added ${cvs} CVs ${i.workDayLabel} against ${teamGoal}.${who}` })
  }
  if (i.offersPending > 0) pushes.push({ icon: '📨', tone: 'info', text: `${plural(i.offersPending, 'offer')} awaiting candidate response. Ask the team to follow up today.` })
  if (i.joinings.length === 0 && i.dayOfMonth >= 5) {
    const last = i.lastJoining ? ` Last joining: ${i.lastJoining.name} on ${formatShortDate(i.lastJoining.date)}.` : ''
    pushes.push({ icon: '🎯', tone: 'push', text: `No joining this month yet, ${i.offersThisMonth === 0 ? 'and no offer extended' : plural(i.offersThisMonth, 'offer') + ' extended'}.${last}` })
  }
  if (hasTarget && pct < 100) pushes.push({ icon: '📊', tone: 'push', text: `Team is at ${pct}% of target, ${rupees(target - revenue)} to go with ${i.daysLeft === 0 ? 'today as the last day' : plural(i.daysLeft, 'day') + ' left'}.` })
  if (i.staleCount > 0) pushes.push({ icon: '⏳', tone: 'push', text: `${plural(i.staleCount, 'candidate')} with no update for 7+ days across the team.` })

  const nudges = [...(win ? [win] : []), ...pushes].slice(0, 4)

  const hour = Math.floor(i.nowMinutes / 60)
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const teamLabel = i.role === 'sr_team_leader'
    ? `${i.groups.length} team${i.groups.length === 1 ? '' : 's'}, ${plural(headcount, 'recruiter')}`
    : plural(headcount, 'recruiter')

  return {
    greeting: `${part}, ${i.firstName}`,
    headline: 'Your team at a glance',
    tiles, rows, nudges, pct, hasTarget, teamLabel,
  }
}

// Same rule as the dashboards: blank target -> 5 for TL, 2 for recruiter; a person who left
// (or whose target ended) before this month contributes 0.
export function monthlyTargetFor(
  u: { role: string; monthly_target: any; last_working_date?: string | null; target_end_date?: string | null },
  monthStartYmd: string,
): number {
  const base = u.monthly_target !== null && u.monthly_target !== undefined && u.monthly_target !== ''
    ? Number(u.monthly_target) : (u.role === 'team_leader' ? 5 : 2)
  if (base <= 0) return 0
  const cutoffs = [u.last_working_date, u.target_end_date].filter(Boolean) as string[]
  if (cutoffs.length && cutoffs.sort()[0] < monthStartYmd) return 0
  return base
}

export { monthBounds }