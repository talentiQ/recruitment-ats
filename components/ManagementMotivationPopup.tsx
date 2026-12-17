// components/ManagementMotivationPopup.tsx
// Daily company-pulse popup for ceo / ops_head / finance_head / system_admin. Once per day (IST).
'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import {
  DAILY_CV_TARGET, istYmd, istMinutes, lastWorkingDay, monthBounds,
  istDayStartIso, parseTimeToMinutes, addDays,
} from '@/lib/dailyMotivation'
import { monthlyTargetFor } from '@/lib/managerBrief'
import { buildManagementBrief, MgmtBrief, MgmtTeamRow, DueList, rupees } from '@/lib/managementBrief'

const MGMT_ROLES = ['ceo', 'ops_head', 'finance_head', 'system_admin']
const TERMINAL_STAGES = ['joined', 'interview_rejected', 'screening_rejected', 'renege', 'offer_accepted', 'offer_rejected', 'on_hold']
const STALE_DAYS = 7

const formatTime = (mins: number) => {
  const h = Math.floor(mins / 60), m = mins % 60
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
const num = (v: any) => parseFloat(v) || 0
const emptyDue = (): DueList => ({ count: 0, value: 0, names: [] })

export default function ManagementMotivationPopup({ userId, fullName, role }: { userId?: string; fullName?: string; role?: string }) {
  const [brief, setBrief] = useState<MgmtBrief | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!userId || !role || !MGMT_ROLES.includes(role)) return
    const today = istYmd()
    const key = `daily_mgmt_brief_shown_${userId}`
    try { if (localStorage.getItem(key) === today) return } catch {}

    ;(async () => {
      try {
        const nowMs = Date.now()
        const wd = lastWorkingDay(today)
        const mb = monthBounds(today)
        const nowMin = istMinutes(nowMs)
        const [ty, tm] = today.split('-').map(Number)
        const fyStart = `${tm >= 4 ? ty : ty - 1}-04-01`
        const daysInMonth = mb.dayOfMonth + mb.daysLeft
        const prevStart = tm === 1 ? `${ty - 1}-12-01` : `${ty}-${String(tm - 1).padStart(2, '0')}-01`
        const prevCap = addDays(prevStart, mb.dayOfMonth)                 // same number of days into last month
        const prevEnd = prevCap < mb.start ? prevCap : mb.start           // never spill into this month
        const weekEnd = addDays(today, 7)
        const staleCutoff = new Date(nowMs - STALE_DAYS * 86400000).toISOString()

        const [usersRes, teamsRes, joinRes, prevRes, cvRes, intRes, offersRes, renegeRes, expectedRes, staleRes] = await Promise.all([
          supabase.from('users')
            .select('id, full_name, role, team_id, monthly_target, last_working_date, target_end_date, is_active')
            .in('role', ['recruiter', 'team_leader'])
            .or(`is_active.eq.true,last_working_date.gte.${fyStart}`),
          supabase.from('teams').select('id, name').eq('is_active', true),
          supabase.from('candidates').select('assigned_to, team_id, full_name, revenue_earned')
            .eq('current_stage', 'joined').gte('date_joined', mb.start).lt('date_joined', mb.next),
          supabase.from('candidates').select('revenue_earned')
            .eq('current_stage', 'joined').gte('date_joined', prevStart).lt('date_joined', prevEnd),
          supabase.from('candidates').select('assigned_to, team_id')
            .gte('created_at', wd.startIso).lt('created_at', wd.endIso),
          supabase.from('interviews').select('interview_time')
            .eq('interview_date', today).in('status', ['scheduled', 'rescheduled']).eq('client_hold', false),
          supabase.from('offers').select('status')
            .gte('created_at', istDayStartIso(mb.start)).lt('created_at', istDayStartIso(mb.next)),
          supabase.from('offers').select('fixed_ctc, revenue_percentage, offer_date, actual_joining_date')
            .eq('status', 'renege'),
          supabase.from('offers')
            .select('billable_ctc, revenue_percentage, actual_joining_date, candidates!inner(full_name, current_stage)')
            .eq('status', 'accepted').eq('candidates.current_stage', 'offer_accepted'),
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .not('current_stage', 'in', `(${TERMINAL_STAGES.map(s => `"${s}"`).join(',')})`)
            .lt('last_activity_date', staleCutoff),
        ])

        // People, targets, teams
        const users = usersRes.data || []
        const active = users.filter((u: any) => u.is_active)
        const activeRecruiters = active.filter((u: any) => u.role === 'recruiter')
        const targetTotal = users.reduce((s: number, u: any) => s + monthlyTargetFor(u, mb.start), 0)

        // Joinings MTD
        const joined = joinRes.data || []
        const revenueMtd = joined.reduce((s: number, c: any) => s + num(c.revenue_earned), 0)
        const revenuePrev = (prevRes.data || []).reduce((s: number, c: any) => s + num(c.revenue_earned), 0)
        const joinersByRecruiter: Record<string, { revenue: number; count: number }> = {}
        joined.forEach((c: any) => {
          const r = (joinersByRecruiter[c.assigned_to] ||= { revenue: 0, count: 0 })
          r.revenue += num(c.revenue_earned); r.count += 1
        })
        const nameById: Record<string, string> = {}
        users.forEach((u: any) => { nameById[u.id] = u.full_name })
        const topEntry = Object.entries(joinersByRecruiter).sort((a, b) => b[1].revenue - a[1].revenue)[0]
        const topRecruiter = topEntry && nameById[topEntry[0]]
          ? { name: nameById[topEntry[0]], revenue: topEntry[1].revenue, joinings: topEntry[1].count } : null
        const recruitersWithoutJoining = activeRecruiters.filter((u: any) => !joinersByRecruiter[u.id]).length

        // CVs on the last working day
        const cvRows = cvRes.data || []
        const cvByRecruiter: Record<string, number> = {}
        const cvByTeam: Record<string, number> = {}
        cvRows.forEach((c: any) => {
          cvByRecruiter[c.assigned_to] = (cvByRecruiter[c.assigned_to] || 0) + 1
          if (c.team_id) cvByTeam[c.team_id] = (cvByTeam[c.team_id] || 0) + 1
        })
        const cvsTotal = activeRecruiters.reduce((s: number, u: any) => s + (cvByRecruiter[u.id] || 0), 0)
        const zeroCvRecruiters = activeRecruiters.filter((u: any) => !cvByRecruiter[u.id]).length

        // Teams
        const teams: MgmtTeamRow[] = (teamsRes.data || []).map((t: any) => {
          const tj = joined.filter((c: any) => c.team_id === t.id)
          return {
            name: t.name,
            revenue: tj.reduce((s: number, c: any) => s + num(c.revenue_earned), 0),
            joinings: tj.length,
            cvs: cvByTeam[t.id] || 0,
            goal: activeRecruiters.filter((u: any) => u.team_id === t.id).length * DAILY_CV_TARGET,
          }
        })

        // Interviews today (upcoming only)
        const upcoming = (intRes.data || [])
          .map((r: any) => parseTimeToMinutes(r.interview_time))
          .filter((m): m is number => m !== null && m >= nowMin)
          .sort((a, b) => a - b)

        // Offers this month
        const offers = offersRes.data || []

        // Reneges this month (same date rule as the management dashboard)
        const reneges = (renegeRes.data || []).filter((o: any) => {
          const d = (o.actual_joining_date ?? o.offer_date)?.slice(0, 10)
          return d && d >= mb.start && d < mb.next
        })
        const revenueLost = reneges.reduce((s: number, o: any) => s + (num(o.fixed_ctc) * (num(o.revenue_percentage) || 8.33)) / 100, 0)

        // Accepted offers awaiting joining: expected value, due this week / month, overdue
        const dueWeek = emptyDue(), dueMonth = emptyDue(), overdue = emptyDue()
        let expectedTotal = 0
        ;(expectedRes.data || []).forEach((o: any) => {
          const value = (num(o.billable_ctc) * num(o.revenue_percentage)) / 100
          const name = o.candidates?.full_name || 'Unknown'
          const d = o.actual_joining_date?.slice(0, 10)
          expectedTotal += value
          if (!d) return
          if (d < today) { overdue.count++; overdue.value += value; overdue.names.push(name) }
          else {
            if (d < mb.next) { dueMonth.count++; dueMonth.value += value }
            if (d <= weekEnd) { dueWeek.count++; dueWeek.value += value; dueWeek.names.push(name) }
          }
        })

        const result = buildManagementBrief({
          firstName: (fullName || 'there').split(' ')[0],
          nowMinutes: nowMin,
          workDayLabel: wd.label,
          dailyTarget: DAILY_CV_TARGET,
          dayOfMonth: mb.dayOfMonth, daysInMonth, daysLeft: mb.daysLeft,
          revenueMtd, joiningsMtd: joined.length, revenuePrev, joiningsPrev: (prevRes.data || []).length,
          targetTotal,
          activeRecruiters: activeRecruiters.length, cvsTotal, zeroCvRecruiters,
          interviewsToday: upcoming.length,
          nextInterviewTime: upcoming.length ? formatTime(upcoming[0]) : null,
          offersMonth: offers.length,
          offersAcceptedMonth: offers.filter((o: any) => o.status === 'accepted').length,
          expectedTotal, dueThisMonth: dueMonth, dueWeek, overdue,
          renegeCount: reneges.length, revenueLost,
          recruitersWithoutJoining, topRecruiter,
          staleCount: staleRes.count || 0,
          teams,
        })

        setBrief(result)
        setOpen(true)
      } catch (e) {
        console.error('ManagementMotivationPopup error:', e)   // never block the dashboard
      }
    })()
  }, [userId, role, fullName])

  const dismiss = () => {
    setOpen(false)
    try { localStorage.setItem(`daily_mgmt_brief_shown_${userId}`, istYmd()) } catch {}
  }

  if (!open || !brief) return null

  const tileTone: Record<string, string> = {
    good: 'bg-green-50 border-green-200 text-green-900',
    warn: 'bg-amber-50 border-amber-200 text-amber-900',
    neutral: 'bg-blue-50 border-blue-200 text-blue-900',
  }
  const nudgeTone: Record<string, string> = {
    win: 'bg-green-50 border-green-200 text-green-900',
    push: 'bg-amber-50 border-amber-200 text-amber-900',
    info: 'bg-blue-50 border-blue-200 text-blue-900',
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onClick={dismiss}>
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="bg-gradient-to-r from-indigo-600 to-purple-600 px-6 py-5 text-white">
          <div className="text-sm opacity-90">{brief.greeting}</div>
          <div className="text-2xl font-bold">{brief.headline}</div>
        </div>

        <div className="grid grid-cols-2 gap-3 px-6 pt-5 sm:grid-cols-3">
          {brief.tiles.map((t, idx) => (
            <div key={idx} className={`rounded-lg border px-3 py-2 ${tileTone[t.tone]}`}>
              <div className="text-xs opacity-80">{t.label}</div>
              <div className="text-lg font-bold">{t.value}</div>
              <div className="text-xs opacity-80">{t.sub}</div>
            </div>
          ))}
        </div>

        <div className="space-y-2 px-6 pt-4">
          {brief.nudges.map((n, idx) => (
            <div key={idx} className={`flex items-start gap-3 rounded-lg border px-3 py-2 text-sm ${nudgeTone[n.tone]}`}>
              <span className="text-lg leading-5">{n.icon}</span>
              <span>{n.text}</span>
            </div>
          ))}
        </div>

        {brief.teams.length > 0 && (
          <div className="px-6 pt-4">
            <div className="mb-1 text-sm font-semibold text-gray-700">Teams this month</div>
            <div className="overflow-hidden rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-xs text-gray-500">
                  <tr>
                    <th className="px-3 py-2 text-left">Team</th>
                    <th className="px-2 py-2 text-right">Revenue</th>
                    <th className="px-2 py-2 text-center">Joinings</th>
                    <th className="px-2 py-2 text-center">CVs yesterday</th>
                  </tr>
                </thead>
                <tbody>
                  {brief.teams.map((t, idx) => (
                    <tr key={idx} className="border-t border-gray-100">
                      <td className="px-3 py-2 font-medium text-gray-900">{t.name}</td>
                      <td className="px-2 py-2 text-right font-semibold">{rupees(t.revenue)}</td>
                      <td className="px-2 py-2 text-center">{t.joinings}</td>
                      <td className={`px-2 py-2 text-center font-semibold ${t.goal > 0 && t.cvs < t.goal ? 'text-red-600' : 'text-green-700'}`}>{t.cvs}/{t.goal}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="p-6">
          <button onClick={dismiss} className="w-full rounded-lg bg-indigo-600 py-2.5 font-semibold text-white hover:bg-indigo-700">
            Got it 👍
          </button>
        </div>
      </div>
    </div>
  )
}