// components/ManagerMotivationPopup.tsx
// Daily brief popup for team_leader and sr_team_leader. Once per day (IST), dismissible.
'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import {
  DAILY_CV_TARGET, istYmd, istMinutes, lastWorkingDay, monthBounds,
  istDayStartIso, parseTimeToMinutes,
} from '@/lib/dailyMotivation'
import { buildBrief, monthlyTargetFor, Brief, BriefMember, BriefGroup } from '@/lib/managerBrief'

const TERMINAL_STAGES = ['joined', 'interview_rejected', 'screening_rejected', 'renege', 'offer_accepted', 'offer_rejected', 'on_hold']
const STALE_DAYS = 7

const formatTime = (mins: number) => {
  const h = Math.floor(mins / 60), m = mins % 60
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}

export default function ManagerMotivationPopup({ userId, fullName, role }: { userId?: string; fullName?: string; role?: string }) {
  const [brief, setBrief] = useState<Brief | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!userId || (role !== 'team_leader' && role !== 'sr_team_leader')) return
    const today = istYmd()
    const key = `daily_manager_brief_shown_${userId}`
    try { if (localStorage.getItem(key) === today) return } catch {}

    ;(async () => {
      try {
        // ── 1. Resolve the team (same rules as the TL / Sr.TL dashboards) ────
        const [ty, tm] = today.split('-').map(Number)
        const fyStart = `${tm >= 4 ? ty : ty - 1}-04-01`
        const cols = 'id, full_name, role, reports_to, monthly_target, last_working_date, target_end_date, is_active'
        const activeOrFy = `is_active.eq.true,last_working_date.gte.${fyStart}`

        let scope: any[] = []          // everyone counted toward target + revenue (TLs, recruiters, recent leavers)
        let groups: BriefGroup[] = []

        if (role === 'team_leader') {
          const { data } = await supabase.from('users').select(cols)
            .eq('reports_to', userId).eq('role', 'recruiter').or(activeOrFy)
          scope = data || []
          groups = scope.filter(u => u.is_active).map(u => ({ id: u.id, name: u.full_name }))
        } else {
          const { data: direct } = await supabase.from('users').select(cols)
            .eq('reports_to', userId).or(activeOrFy)
          const directList = direct || []
          const tlIds = directList.filter(u => u.role === 'team_leader').map(u => u.id)
          let indirect: any[] = []
          if (tlIds.length) {
            const { data: recs } = await supabase.from('users').select(cols)
              .in('reports_to', tlIds).eq('role', 'recruiter').or(activeOrFy)
            indirect = recs || []
          }
          scope = [...directList, ...indirect]
          groups = directList.filter(u => u.role === 'team_leader' && u.is_active).map(u => ({ id: u.id, name: u.full_name }))
          if (directList.some(u => u.role === 'recruiter' && u.is_active)) groups.push({ id: userId, name: 'Direct reports' })
        }

        // Only active recruiters carry the daily CV benchmark
        const members: BriefMember[] = scope
          .filter(u => u.role === 'recruiter' && u.is_active)
          .map(u => ({ id: u.id, name: u.full_name, groupId: role === 'team_leader' ? u.id : (u.reports_to === userId ? userId : u.reports_to) }))
        if (members.length === 0) return
        const ids = members.map(m => m.id)
        const scopeIds = scope.map(u => u.id)
        const monthStartYmd = `${ty}-${String(tm).padStart(2, '0')}-01`
        const targetByMember: Record<string, number> = {}
        scope.forEach(u => { targetByMember[u.id] = monthlyTargetFor(u, monthStartYmd) })

        // ── 2. Fetch everything in parallel ──────────────────────────────────
        const nowMs = Date.now()
        const wd = lastWorkingDay(today)
        const mb = monthBounds(today)
        const nowMin = istMinutes(nowMs)
        const staleCutoff = new Date(nowMs - STALE_DAYS * 86400000).toISOString()

        const [cvRes, intRes, pendRes, offRes, joinRes, lastRes, staleRes] = await Promise.all([
          supabase.from('candidates').select('assigned_to')
            .in('assigned_to', ids).gte('created_at', wd.startIso).lt('created_at', wd.endIso),
          supabase.from('interviews').select('recruiter_id, interview_time')
            .in('recruiter_id', ids).eq('interview_date', today)
            .in('status', ['scheduled', 'rescheduled']).eq('client_hold', false),
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .in('assigned_to', scopeIds).eq('current_stage', 'offer_extended'),
          supabase.from('offers').select('id', { count: 'exact', head: true })
            .in('recruiter_id', scopeIds)
            .gte('created_at', istDayStartIso(mb.start)).lt('created_at', istDayStartIso(mb.next)),
          supabase.from('candidates').select('assigned_to, original_assigned_to, full_name, date_joined, revenue_earned')
            .or(`assigned_to.in.(${scopeIds.join(',')}),original_assigned_to.in.(${scopeIds.join(',')})`)
            .eq('current_stage', 'joined')
            .gte('date_joined', mb.start).lt('date_joined', mb.next),
          supabase.from('candidates').select('full_name, date_joined')
            .in('assigned_to', scopeIds).eq('current_stage', 'joined')
            .not('date_joined', 'is', null).order('date_joined', { ascending: false }).limit(1),
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .in('assigned_to', scopeIds)
            .not('current_stage', 'in', `(${TERMINAL_STAGES.map(s => `"${s}"`).join(',')})`)
            .lt('last_activity_date', staleCutoff),
        ])

        // ── 3. Shape the data ────────────────────────────────────────────────
        const cvsByMember: Record<string, number> = {}
        ;(cvRes.data || []).forEach((r: any) => { cvsByMember[r.assigned_to] = (cvsByMember[r.assigned_to] || 0) + 1 })

        const interviewsByMember: Record<string, number> = {}
        const upcomingTimes: number[] = []
        ;(intRes.data || []).forEach((r: any) => {
          const m = parseTimeToMinutes(r.interview_time)
          if (m !== null && m >= nowMin) {
            interviewsByMember[r.recruiter_id] = (interviewsByMember[r.recruiter_id] || 0) + 1
            upcomingTimes.push(m)
          }
        })
        upcomingTimes.sort((a, b) => a - b)

        const last = lastRes.data?.[0]
        const result = buildBrief({
          firstName: (fullName || 'there').split(' ')[0],
          role: role as 'team_leader' | 'sr_team_leader',
          todayYmd: today,
          nowMinutes: nowMin,
          workDayLabel: wd.label,
          dailyTarget: DAILY_CV_TARGET,
          members, groups, cvsByMember, interviewsByMember,
          nextInterviewTime: upcomingTimes.length ? formatTime(upcomingTimes[0]) : null,
          offersPending: pendRes.count || 0,
          offersThisMonth: offRes.count || 0,
          joinings: (joinRes.data || []).map((c: any) => ({
            recruiterId: scopeIds.includes(c.assigned_to) ? c.assigned_to : c.original_assigned_to, name: c.full_name, date: c.date_joined, revenue: c.revenue_earned || 0,
          })),
          lastJoining: last ? { name: last.full_name, date: last.date_joined } : null,
          targetByMember,
          daysLeft: mb.daysLeft,
          dayOfMonth: mb.dayOfMonth,
          staleCount: staleRes.count || 0,
        })

        setBrief(result)
        setOpen(true)
      } catch (e) {
        console.error('ManagerMotivationPopup error:', e)   // never block the dashboard
      }
    })()
  }, [userId, role, fullName])

  const dismiss = () => {
    setOpen(false)
    try { localStorage.setItem(`daily_manager_brief_shown_${userId}`, istYmd()) } catch {}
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
  const isSr = role === 'sr_team_leader'

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onClick={dismiss}>
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="bg-gradient-to-r from-indigo-600 to-blue-600 px-6 py-5 text-white">
          <div className="text-sm opacity-90">{brief.greeting} · {brief.teamLabel}</div>
          <div className="text-2xl font-bold">{brief.headline}</div>
        </div>

        <div className="grid grid-cols-2 gap-3 px-6 pt-5 sm:grid-cols-3">
          {brief.tiles.map((t, idx) => (
            <div key={idx} className={`rounded-lg border px-3 py-2 ${tileTone[t.tone]}`}>
              <div className="text-xs opacity-80">{t.label}</div>
              <div className="text-xl font-bold">{t.value}</div>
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

        {brief.rows.length > 0 && (
          <div className="px-6 pt-4">
            <div className="mb-1 text-sm font-semibold text-gray-700">{isSr ? 'By team' : 'By recruiter'}</div>
            <div className="overflow-hidden rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-xs text-gray-500">
                  <tr>
                    <th className="px-3 py-2 text-left">{isSr ? 'Team Leader' : 'Recruiter'}</th>
                    <th className="px-2 py-2 text-center">CVs</th>
                    <th className="px-2 py-2 text-center">Interviews</th>
                    <th className="px-2 py-2 text-center">Joinings</th>
                    <th className="px-2 py-2 text-center">Target</th>
                  </tr>
                </thead>
                <tbody>
                  {brief.rows.map((r, idx) => (
                    <tr key={idx} className="border-t border-gray-100">
                      <td className="px-3 py-2 font-medium text-gray-900">{r.name}</td>
                      <td className={`px-2 py-2 text-center font-semibold ${r.cvs >= r.goal ? 'text-green-700' : 'text-red-600'}`}>{r.cvs}/{r.goal}</td>
                      <td className="px-2 py-2 text-center">{r.interviews}</td>
                      <td className="px-2 py-2 text-center">{r.joinings}</td>
                      <td className="px-2 py-2 text-center">{r.pct === null ? '–' : `${r.pct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="p-6">
          <button onClick={dismiss} className="w-full rounded-lg bg-indigo-600 py-2.5 font-semibold text-white hover:bg-indigo-700">
            Got it, let's go 💪
          </button>
        </div>
      </div>
    </div>
  )
}