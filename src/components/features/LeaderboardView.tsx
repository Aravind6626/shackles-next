'use client'

import { useState, useEffect, useCallback } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getLeaderboardData, type LeaderboardData } from '@/server/actions/marking'

interface LeaderboardViewProps {
  eventId: string
  onRefresh?: () => void
}

function escapeCsvCell(value: string | number): string {
  const s = String(value)
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return `"${neutralized.replace(/"/g, '""')}"`
}

export function LeaderboardView({ eventId }: LeaderboardViewProps) {
  const [leaderboard, setLeaderboard] = useState<LeaderboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const fetchLeaderboard = useCallback(async () => {
    setError('')
    setLoading(true)
    const response = await getLeaderboardData(eventId)
    if (!response.success || !response.leaderboard) {
      setError(response.error || 'Failed to fetch leaderboard')
      setLoading(false)
      return
    }
    setLeaderboard(response.leaderboard)
    setLoading(false)
  }, [eventId])

  useEffect(() => {
    void fetchLeaderboard()
  }, [fetchLeaderboard])

  const handleExportCsv = () => {
    if (!leaderboard) return
    const headers = [
      'Rank',
      'Name',
      'Code',
      'Members',
      ...leaderboard.components.map((c) => `${c.name} (/${c.maxMarks})`),
      `Total (/${leaderboard.maxMarks})`,
    ]
    const rows = leaderboard.entries.map((e) => [
      e.rank,
      e.name,
      e.subtitle || '',
      e.memberCount,
      ...leaderboard.components.map((c) => {
        const match = e.criterionAverages.find((a) => a.criterionId === c.id)
        return match ? match.average.toFixed(2) : '0.00'
      }),
      e.totalScore.toFixed(2),
    ])
    const csv = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `leaderboard-${leaderboard.eventName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  if (loading) {
    return <p className="py-8 text-center text-sm text-gray-500">Loading leaderboard...</p>
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        <p>{error}</p>
        <Button onClick={fetchLeaderboard} className="mt-3" size="sm">Retry</Button>
      </div>
    )
  }

  if (!leaderboard || leaderboard.components.length === 0) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800">
        No scoring criteria configured for this event yet.
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-xl bg-gray-50 border border-gray-200 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Max Marks</p>
          <p className="text-2xl font-bold text-gray-900 mt-0.5">{leaderboard.maxMarks}</p>
        </div>
        <div className="rounded-xl bg-gray-50 border border-gray-200 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Judges</p>
          <p className="text-2xl font-bold text-gray-900 mt-0.5">{leaderboard.numberOfJudges}</p>
        </div>
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Scored</p>
          <p className="text-2xl font-bold text-emerald-800 mt-0.5">{leaderboard.totalScored}</p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-200">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
              <th className="py-3 px-3 text-left">Rank</th>
              <th className="py-3 px-3 text-left">Name</th>
              <th className="py-3 px-3 text-center">Members</th>
              {leaderboard.components.map((comp) => (
                <th key={comp.id} className="py-3 px-3 text-right">
                  <div>{comp.name}</div>
                  <div className="font-normal text-gray-400">/{comp.maxMarks}</div>
                </th>
              ))}
              <th className="py-3 px-3 text-right border-l border-gray-200">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {leaderboard.entries.length === 0 ? (
              <tr>
                <td colSpan={leaderboard.components.length + 4} className="py-8 text-center text-gray-500">
                  No scores entered yet.
                </td>
              </tr>
            ) : (
              leaderboard.entries.map((entry, idx) => (
                <tr key={entry.entryId} className="hover:bg-gray-50">
                  <td className="py-3 px-3 font-bold text-base">
                    {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : entry.rank}
                  </td>
                  <td className="py-3 px-3">
                    <p className="font-semibold text-gray-900">{entry.name}</p>
                    {entry.subtitle && <p className="text-[11px] font-mono text-gray-400">{entry.subtitle}</p>}
                  </td>
                  <td className="py-3 px-3 text-center text-gray-600">{entry.memberCount}</td>
                  {leaderboard.components.map((comp) => {
                    const avg = entry.criterionAverages.find((a) => a.criterionId === comp.id)
                    return (
                      <td key={comp.id} className="py-3 px-3 text-right text-gray-700 font-medium">
                        {avg ? avg.average.toFixed(2) : '—'}
                      </td>
                    )
                  })}
                  <td className="py-3 px-3 text-right border-l border-gray-200 font-black text-gray-900">
                    {entry.totalScore.toFixed(2)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={fetchLeaderboard} variant="outline" size="sm" className="cursor-pointer">
          <RefreshCw size={14} className="mr-1.5" /> Refresh
        </Button>
        {leaderboard.entries.length > 0 && (
          <Button type="button" onClick={handleExportCsv} variant="outline" size="sm" className="cursor-pointer">
            <Download size={14} className="mr-1.5" /> Export CSV
          </Button>
        )}
      </div>
    </div>
  )
}
