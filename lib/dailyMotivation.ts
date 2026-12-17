// lib/dailyMotivation.ts
// Pure logic for the recruiter daily motivation popup.
// No React, no Supabase: everything here can be tested on its own.
// All dates are computed in IST so the result is the same on any server or browser timezone.

export const DAILY_CV_TARGET = 5          // CVs (candidates.created_at) per working day
export const MIN_DAY_FOR_CONVERSION = 5   // don't nag about "no offer this month" before the 5th
export const MAX_NUDGES = 4

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// ─── Date helpers (IST) ──────────────────────────────────────────────────────

export function istYmd(nowMs: number = Date.now()): string {
  return new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10)
}

export function istMinutes(nowMs: number = Date.now()): number {
  const d = new Date(nowMs + IST_OFFSET_MS)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function weekdayName(ymd: string): string {
  return WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()]
}

export function istDayStartIso(ymd: string): string {
  return new Date(`${ymd}T00:00:00+05:30`).toISOString()
}

export function formatShortDate(value: string): string {
  const ymd = value.slice(0, 10)
  const [, m, d] = ymd.split('-').map(Number)
  return `${d} ${MONTHS[m - 1]}`
}

export function monthBounds(todayYmd: string) {
  const [y, m, d] = todayYmd.split('-').map(Number)
  const nextY = m === 12 ? y + 1 : y
  const nextM = m === 12 ? 1 : m + 1
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return {
    start: `${y}-${String(m).padStart(2, '0')}-01`,
    next: `${nextY}-${String(nextM).padStart(2, '0')}-01`,
    daysLeft: daysInMonth - d,
    dayOfMonth: d,
  }
}

// "Yesterday", except Sundays are skipped: Monday looks back to Saturday.
// (Public holidays are not excluded.)
export function lastWorkingDay(todayYmd: string) {
  const dow = new Date(`${todayYmd}T00:00:00Z`).getUTCDay() // 0 = Sunday
  const back = dow === 1 ? 2 : 1
  const ymd = addDays(todayYmd, -back)
  return {
    ymd,
    label: back === 1 ? 'yesterday' : `on ${weekdayName(ymd)}`,
    startIso: istDayStartIso(ymd),
    endIso: istDayStartIso(addDays(ymd, 1)),
  }
}

// interview_time is a varchar: handles "14:30", "9:00", "2:30 PM", "10:00AM"
export function parseTimeToMinutes(t: string | null | undefined): number | null {
  if (!t) return null
  const s = t.trim().toUpperCase()
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/)
  if (!m) return null
  let h = parseInt(m[1], 10)
  const min = parseInt(m[2] || '0', 10)
  if (m[3] === 'PM' && h !== 12) h += 12
  if (m[3] === 'AM' && h === 12) h = 0
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

// ─── Message building ────────────────────────────────────────────────────────

export interface MotivationInput {
  firstName: string
  todayYmd: string
  nowMinutes: number                 // IST minutes since midnight, for the greeting
  workDay: { label: string; cvs: number }
  dailyTarget: number
  interviewsToday: { count: number; nextTime: string | null; nextName: string | null }
  offersPending: number
  offersThisMonth: number
  joiningsThisMonth: number
  lastJoining: { name: string; date: string } | null
  monthlyRevenue: number
  monthlyTarget: number
  daysLeft: number
  dayOfMonth: number
  staleCount: number
}

export type NudgeTone = 'win' | 'push' | 'info'
export interface Nudge { icon: string; text: string; tone: NudgeTone }
export interface Motivation {
  greeting: string
  headline: string
  nudges: Nudge[]
  pct: number                        // monthly target achievement, 0 when no target is set
  hasTarget: boolean
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const rupees = (n: number) => `Rs. ${Math.round(n).toLocaleString('en-IN')}`
const daysLeftText = (d: number) =>
  d === 0 ? 'Today is the last day of the month.' : `${plural(d, 'day')} left this month.`

// Deterministic per-day rotation so wording changes daily but never flickers on re-render
const pick = <T,>(arr: T[], seed: number): T => arr[seed % arr.length]

export function buildMotivation(i: MotivationInput): Motivation {
  const seed = Math.floor(Date.parse(`${i.todayYmd}T00:00:00Z`) / 86400000)
  const pct = i.monthlyTarget > 0 ? Math.round((i.monthlyRevenue / i.monthlyTarget) * 100) : 0
  const hasTarget = i.monthlyTarget > 0
  const cvs = i.workDay.cvs
  const goal = i.dailyTarget

  // ── Win: at most one, always shown first ──────────────────────────────────
  let win: Nudge | null = null
  if (hasTarget && pct >= 200) {
    win = { icon: '👑', tone: 'win', text: `You're at ${pct}% of your monthly target. Legend territory.` }
  } else if (hasTarget && pct >= 150) {
    win = { icon: '🚀', tone: 'win', text: `${pct}% of your monthly target. You're an Achiever, and Legend is at 200%.` }
  } else if (hasTarget && pct >= 100) {
    win = { icon: '⭐', tone: 'win', text: `Monthly target achieved (${pct}%). Reach 150% to become an Achiever.` }
  } else if (cvs >= goal) {
    win = { icon: '✅', tone: 'win', text: `${plural(cvs, 'CV')} added ${i.workDay.label}, on target. Keep that rhythm going.` }
  } else if (i.joiningsThisMonth >= 1) {
    win = { icon: '🎉', tone: 'win', text: `${plural(i.joiningsThisMonth, 'joining')} this month already. Momentum is on your side.` }
  }

  // ── Pushes, in priority order ─────────────────────────────────────────────
  const pushes: Nudge[] = []

  if (i.interviewsToday.count > 0) {
    const next = i.interviewsToday.nextTime
      ? `, next at ${i.interviewsToday.nextTime}${i.interviewsToday.nextName ? ` (${i.interviewsToday.nextName})` : ''}`
      : ''
    pushes.push({
      icon: '🎥', tone: 'info',
      text: `${plural(i.interviewsToday.count, 'interview')} still to go today${next}. Brief the candidate before it starts.`,
    })
  }

  if (cvs < goal) {
    let text: string
    if (cvs === 0) {
      text = pick([
        `No CVs added ${i.workDay.label}. Start early today and aim for ${goal}.`,
        `${i.workDay.label[0].toUpperCase()}${i.workDay.label.slice(1)} had no CVs added. A strong morning fixes that: aim for ${goal}.`,
      ], seed)
    } else if (cvs * 2 <= goal) {
      text = pick([
        `Only ${plural(cvs, 'CV')} ${i.workDay.label} against a daily goal of ${goal}. Let's double it today.`,
        `You added ${plural(cvs, 'CV')} ${i.workDay.label} (goal: ${goal}). Double your effort today.`,
      ], seed)
    } else {
      text = `${plural(cvs, 'CV')} ${i.workDay.label}, just ${goal - cvs} short of the daily goal of ${goal}. Close the gap today.`
    }
    pushes.push({ icon: '📄', tone: 'push', text })
  }

  if (i.offersPending > 0) {
    pushes.push({
      icon: '📨', tone: 'info',
      text: `${plural(i.offersPending, 'offer')} awaiting a response. A follow-up call today keeps them warm.`,
    })
  }

  if (i.joiningsThisMonth === 0 && i.dayOfMonth >= MIN_DAY_FOR_CONVERSION) {
    const first = i.offersThisMonth === 0
      ? 'No offer extended this month yet.'
      : `${plural(i.offersThisMonth, 'offer')} extended this month, no joining yet.`
    const last = i.lastJoining
      ? ` Your last joining was ${i.lastJoining.name} on ${formatShortDate(i.lastJoining.date)}. Time for the next one.`
      : ''
    pushes.push({ icon: '🎯', tone: 'push', text: first + last })
  }

  if (hasTarget && pct < 100) {
    pushes.push({
      icon: '📊', tone: 'push',
      text: `You're at ${pct}% of your monthly target, ${rupees(i.monthlyTarget - i.monthlyRevenue)} to go. ${daysLeftText(i.daysLeft)}`,
    })
  }

  if (i.staleCount > 0) {
    pushes.push({
      icon: '⏳', tone: 'push',
      text: `${plural(i.staleCount, 'candidate')} with no update for 7+ days. Give them a nudge today.`,
    })
  }

  const nudges = [...(win ? [win] : []), ...pushes].slice(0, MAX_NUDGES)

  // ── Greeting + headline ───────────────────────────────────────────────────
  const hour = Math.floor(i.nowMinutes / 60)
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const hasPush = nudges.some(n => n.tone === 'push')
  const headline = win
    ? pick(['Great going!', "You're on a roll!", 'Strong work!'], seed)
    : hasPush
      ? pick(["Let's make today count.", 'Today is a fresh chance.', 'Time to push.'], seed)
      : pick(["You're on track.", 'Steady and strong.'], seed)

  return { greeting: `${part}, ${i.firstName}`, headline, nudges, pct, hasTarget }
}