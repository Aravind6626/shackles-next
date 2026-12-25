'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, Search } from 'lucide-react'
import {
  getEventMarkingOverview,
  saveEventScore,
  type RubricData,
  type ScoringEntry,
} from '@/server/actions/marking'

type ScoreDraft = Record<string, { scores: Record<string, number[]>; notes: string }>

export default function AllocateMarks({ eventId }: { eventId: string }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [eventInfo, setEventInfo] = useState<{ id: string; name: string; participationMode: 'TEAM' | 'INDIVIDUAL' } | null>(null)
  const [rubric, setRubric] = useState<RubricData | null>(null)
  const [entries, setEntries] = useState<ScoringEntry[]>([])
  const [drafts, setDrafts] = useState<ScoreDraft>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [savedId, setSavedId] = useState<string | null>(null)
  const [rowError, setRowError] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [attendedOnly, setAttendedOnly] = useState(false)

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    const res = await getEventMarkingOverview(eventId)
    if (!res.success || !res.event) {
      setError(res.error || 'Failed to load marking data.')
      setLoading(false)
      return
    }

    setEventInfo(res.event)
    setRubric(res.rubric ?? null)
    setEntries(res.entries ?? [])

    const initial: ScoreDraft = {}
    const judges = res.rubric?.numberOfJudges ?? 1
    const criteria = res.rubric?.criteria ?? []
    for (const entry of res.entries ?? []) {
      const scoresMap: Record<string, number[]> = {}
      for (const c of criteria) {
        const existing = entry.scores[c.id] || []
        scoresMap[c.id] = Array.from({ length: judges }, (_, j) => Number(existing[j] ?? 0))
      }
      initial[entry.entryId] = { scores: scoresMap, notes: entry.notes || '' }
    }
    setDrafts(initial)
    setLoading(false)
  }, [eventId])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const updateMark = (entryId: string, criterionId: string, judgeIndex: number, raw: string, maxMarks: number) => {
    const parsed = raw === '' ? 0 : Number(raw)
    const clamped = Number.isFinite(parsed) ? Math.min(maxMarks, Math.max(0, parsed)) : 0
    setDrafts((prev) => {
      const current = prev[entryId] || { scores: {}, notes: '' }
      const arr = [...(current.scores[criterionId] || [])]
      arr[judgeIndex] = clamped
      return {
        ...prev,
        [entryId]: { ...current, scores: { ...current.scores, [criterionId]: arr } },
      }
    })
  }

  const computeTotal = (entryId: string) => {
    if (!rubric) return 0
    const draft = drafts[entryId]
    if (!draft) return 0
    return rubric.criteria.reduce((sum, c) => {
      const arr = draft.scores[c.id] || []
      const avg = arr.reduce((a, b) => a + (Number(b) || 0), 0) / Math.max(1, rubric.numberOfJudges)
      return sum + avg
    }, 0)
  }

  const handleSave = async (entry: ScoringEntry) => {
    if (!rubric) return
    const draft = drafts[entry.entryId]
    if (!draft) return

    setSavingId(entry.entryId)
    setRowError((prev) => ({ ...prev, [entry.entryId]: '' }))
    const res = await saveEventScore({
      eventId,
      entryId: entry.entryId,
      entryType: entry.entryType,
      scores: draft.scores,
      notes: draft.notes,
    })
    setSavingId(null)

    if (!res.success) {
      setRowError((prev) => ({ ...prev, [entry.entryId]: res.error || 'Save failed' }))
      return
    }

    setSavedId(entry.entryId)
    setTimeout(() => setSavedId((cur) => (cur === entry.entryId ? null : cur)), 2000)
  }

  if (loading) {
    return <p className="py-16 text-center text-sm text-gray-500">Loading marking console...</p>
  }

  if (error) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    )
  }

  if (!rubric) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-8 text-center">
        <h3 className="text-lg font-bold text-amber-900">Scoring Criteria Not Set</h3>
        <p className="mt-1 text-sm text-amber-800">
          Configure scoring criteria for {eventInfo?.name || 'this event'} before entering marks.
        </p>
        <Link
          href={`/admin/marking?scoring=${eventId}`}
          className="mt-4 inline-flex rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
        >
          Setup Criteria
        </Link>
      </div>
    )
  }

  const visibleEntries = entries.filter((e) => {
    if (attendedOnly && !e.attended) return false
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      return e.name.toLowerCase().includes(q) || (e.subtitle || '').toLowerCase().includes(q)
    }
    return true
  })

  return (
    <div className="space-y-5">
      {/* Header summary + filters */}
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900">{eventInfo?.name}</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {rubric.title} · {rubric.numberOfJudges} judge{rubric.numberOfJudges > 1 ? 's' : ''} · Max {rubric.maxTotalMarks} marks
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={eventInfo?.participationMode === 'TEAM' ? 'Search teams...' : 'Search participants...'}
              className="rounded-lg border border-gray-300 bg-white py-1.5 pl-8 pr-3 text-sm outline-none focus:border-gray-900"
            />
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-700">
            <input
              type="checkbox"
              checked={attendedOnly}
              onChange={(e) => setAttendedOnly(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            Attended only
          </label>
          <Link
            href={`/admin/marking?leaderboard=${eventId}`}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
          >
            View Leaderboard
          </Link>
        </div>
      </div>

      {visibleEntries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-12 text-center text-sm text-gray-500">
          {attendedOnly
            ? 'No attended entries yet. Uncheck "Attended only" to score all registered entries.'
            : 'No entries registered for this event yet.'}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleEntries.map((entry) => {
            const draft = drafts[entry.entryId] || { scores: {}, notes: '' }
            const total = computeTotal(entry.entryId)
            const isSaving = savingId === entry.entryId
            const isSaved = savedId === entry.entryId

            return (
              <div key={entry.entryId} className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-gray-900">{entry.name}</h3>
                      {entry.attended && (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          Attended
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500">
                      {entry.subtitle ? `${entry.subtitle} · ` : ''}
                      {entry.entryType === 'TEAM' ? `${entry.memberCount} member${entry.memberCount === 1 ? '' : 's'}` : 'Individual'}
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Total</p>
                      <p className="text-lg font-black text-gray-900">
                        {total.toFixed(2)} <span className="text-xs font-medium text-gray-400">/ {rubric.maxTotalMarks}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSave(entry)}
                      disabled={isSaving}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-gray-800 disabled:opacity-50"
                    >
                      {isSaved ? <><Check size={14} /> Saved</> : isSaving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {rubric.criteria.map((c) => (
                    <div key={c.id} className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                      <div className="mb-2 flex items-center justify-between text-xs">
                        <span className="font-semibold text-gray-800">{c.name}</span>
                        <span className="text-gray-500">/ {c.maxMarks}</span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {Array.from({ length: rubric.numberOfJudges }, (_, j) => (
                          <div key={j} className="flex-1 min-w-[68px]">
                            {rubric.numberOfJudges > 1 && (
                              <label className="mb-0.5 block text-[10px] font-medium text-gray-500">J{j + 1}</label>
                            )}
                            <input
                              type="number"
                              min={0}
                              max={c.maxMarks}
                              step="0.5"
                              value={draft.scores[c.id]?.[j] ?? 0}
                              onChange={(e) => updateMark(entry.entryId, c.id, j, e.target.value, c.maxMarks)}
                              className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-right font-semibold text-gray-900 outline-none focus:border-gray-900"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                <input
                  type="text"
                  value={draft.notes}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [entry.entryId]: { ...draft, notes: e.target.value },
                    }))
                  }
                  placeholder="Optional judge note..."
                  className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-700 outline-none focus:border-gray-400"
                />

                {rowError[entry.entryId] && (
                  <p className="text-xs font-medium text-red-600">{rowError[entry.entryId]}</p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
