// components/DailyMotivationPopup.tsx
'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import {
  DAILY_CV_TARGET, buildMotivation, istYmd, istMinutes, lastWorkingDay,
  monthBounds, istDayStartIso, parseTimeToMinutes, addDays, Motivation,
} from '@/lib/dailyMotivation'

const TERMINAL_STAGES = ['joined', 'interview_rejected', 'screening_rejected', 'renege', 'offer_accepted', 'offer_rejected', 'on_hold']
const STALE_DAYS = 7

const formatTime = (mins: number) => {
  const h = Math.floor(mins / 60), m = mins % 60
  const ampm = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${ampm}`
}

export default function DailyMotivationPopup({ userId, fullName, role }: { userId?: string; fullName?: string; role?: string }) {
  const [data, setData] = useState<Motivation | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!userId || role !== 'recruiter' && role !== 'team_leader') return
    const today = istYmd()
    const key = `daily_motivation_shown_${userId}`
    try { if (localStorage.getItem(key) === today) return } catch {}

    ;(async () => {
      try {
        const nowMs = Date.now()
        const wd = lastWorkingDay(today)
        const mb = monthBounds(today)
        const nowMin = istMinutes(nowMs)
        const staleCutoff = new Date(nowMs - STALE_DAYS * 86400000).toISOString()

        const [cvRes, intRes, offPendRes, offMonthRes, joinMonthRes, lastJoinRes, targetRes, staleRes] = await Promise.all([
          // CVs added on the last working day (created_at, IST day window)
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .eq('assigned_to', userId).gte('created_at', wd.startIso).lt('created_at', wd.endIso),
          // Interviews today (IST)
          supabase.from('interviews').select('interview_time')
            .eq('recruiter_id', userId).eq('interview_date', today)
            .in('status', ['scheduled', 'rescheduled']).eq('client_hold', false),
          // Offers awaiting a response
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .eq('assigned_to', userId).eq('current_stage', 'offer_extended'),
          // Offers extended this month
          supabase.from('offers').select('id', { count: 'exact', head: true })
            .eq('recruiter_id', userId)
            .gte('created_at', istDayStartIso(mb.start)).lt('created_at', istDayStartIso(mb.next)),
          // Joinings this month + revenue (same source as the dashboard)
          supabase.from('candidates').select('revenue_earned')
            .eq('assigned_to', userId).eq('current_stage', 'joined')
            .gte('date_joined', mb.start).lt('date_joined', mb.next),
          // Last joining ever
          supabase.from('candidates').select('full_name, date_joined')
            .eq('assigned_to', userId).eq('current_stage', 'joined')
            .not('date_joined', 'is', null).order('date_joined', { ascending: false }).limit(1),
          supabase.from('users').select('monthly_target').eq('id', userId).single(),
          // Stale candidates (same rule as StaleCandidatesBanner)
          supabase.from('candidates').select('id', { count: 'exact', head: true })
            .eq('assigned_to', userId)
            .not('current_stage', 'in', `(${TERMINAL_STAGES.map(s => `"${s}"`).join(',')})`)
            .lt('last_activity_date', staleCutoff),
        ])

        // Upcoming interviews only
        const upcoming = (intRes.data || [])
          .map((r: any) => parseTimeToMinutes(r.interview_time))
          .filter((m): m is number => m !== null && m >= nowMin)
          .sort((a, b) => a - b)

        const joined = joinMonthRes.data || []
        const lastJoin = lastJoinRes.data?.[0]

        const result = buildMotivation({
          firstName: (fullName || 'there').split(' ')[0],
          todayYmd: today,
          nowMinutes: nowMin,
          workDay: { label: wd.label, cvs: cvRes.count || 0 },
          dailyTarget: DAILY_CV_TARGET,
          interviewsToday: {
            count: upcoming.length,
            nextTime: upcoming.length ? formatTime(upcoming[0]) : null,
            nextName: null,
          },
          offersPending: offPendRes.count || 0,
          offersThisMonth: offMonthRes.count || 0,
          joiningsThisMonth: joined.length,
          lastJoining: lastJoin ? { name: lastJoin.full_name, date: lastJoin.date_joined } : null,
          monthlyRevenue: joined.reduce((s: number, c: any) => s + (c.revenue_earned || 0), 0),
          monthlyTarget: Number(targetRes.data?.monthly_target || 0),
          daysLeft: mb.daysLeft,
          dayOfMonth: mb.dayOfMonth,
          staleCount: staleRes.count || 0,
        })

        if (result.nudges.length === 0) return
        setData(result)
        setOpen(true)
      } catch (e) {
        console.error('DailyMotivationPopup error:', e)   // never block the dashboard
      }
    })()
  }, [userId, role, fullName])

  const dismiss = () => {
    setOpen(false)
    try { localStorage.setItem(`daily_motivation_shown_${userId}`, istYmd()) } catch {}
  }

  if (!open || !data) return null

  const toneBg: Record<string, string> = {
    win: 'bg-green-50 border-green-200 text-green-900',
    push: 'bg-amber-50 border-amber-200 text-amber-900',
    info: 'bg-blue-50 border-blue-200 text-blue-900',
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onClick={dismiss}>
      <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="bg-gradient-to-r from-indigo-600 to-blue-600 px-6 py-5 text-white">
          <div className="text-sm opacity-90">{data.greeting}</div>
          <div className="text-2xl font-bold">{data.headline}</div>
          {data.hasTarget && (
            <div className="mt-3">
              <div className="h-2 w-full rounded-full bg-white/25">
                <div className="h-2 rounded-full bg-yellow-300" style={{ width: `${Math.min(data.pct, 100)}%` }} />
              </div>
              <div className="mt-1 text-xs opacity-90">{data.pct}% of monthly target</div>
            </div>
          )}
        </div>
        <div className="space-y-2 px-6 py-5">
          {data.nudges.map((n, idx) => (
            <div key={idx} className={`flex items-start gap-3 rounded-lg border px-3 py-2 text-sm ${toneBg[n.tone]}`}>
              <span className="text-lg leading-5">{n.icon}</span>
              <span>{n.text}</span>
            </div>
          ))}
        </div>
        <div className="px-6 pb-6">
          <button onClick={dismiss} className="w-full rounded-lg bg-indigo-600 py-2.5 font-semibold text-white hover:bg-indigo-700">
            Let's do this 💪
          </button>
        </div>
      </div>
    </div>
  )
}
