'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Plus, Trash2 } from 'lucide-react'
import { getEventRubric, saveEventRubric, type RubricCriterion } from '@/server/actions/marking'

interface ScoringSetupProps {
  eventId: string
  eventName: string
  onSaved?: () => void
}

const DEFAULT_CRITERIA: RubricCriterion[] = [
  { id: 'c1', name: 'Innovation', maxMarks: 30 },
  { id: 'c2', name: 'Execution', maxMarks: 40 },
  { id: 'c3', name: 'Presentation', maxMarks: 30 },
]

export function ScoringSetup({ eventId, eventName, onSaved }: ScoringSetupProps) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState(`${eventName} Scoring`)
  const [numberOfJudges, setNumberOfJudges] = useState(1)
  const [criteria, setCriteria] = useState<RubricCriterion[]>(DEFAULT_CRITERIA)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      const res = await getEventRubric(eventId)
      if (!active) return
      if (res.success && res.rubric) {
        setTitle(res.rubric.title)
        setNumberOfJudges(res.rubric.numberOfJudges)
        setCriteria(res.rubric.criteria.length > 0 ? res.rubric.criteria : DEFAULT_CRITERIA)
      }
      setLoading(false)
    }
    void load()
    return () => {
      active = false
    }
  }, [eventId])

  const totalMaxMarks = criteria.reduce((sum, c) => sum + (Number(c.maxMarks) || 0), 0)

  const handleAdd = () => {
    setCriteria((prev) => [
      ...prev,
      { id: `c_${Date.now()}`, name: '', maxMarks: 10 },
    ])
  }

  const handleRemove = (id: string) => {
    setCriteria((prev) => prev.filter((c) => c.id !== id))
  }

  const handleChange = (id: string, field: 'name' | 'maxMarks', value: string | number) => {
    setCriteria((prev) =>
      prev.map((c) => (c.id === id ? { ...c, [field]: value } : c))
    )
  }

  const handleSave = async () => {
    setError('')
    setSuccess('')

    if (criteria.length === 0) {
      setError('Add at least one scoring criterion.')
      return
    }
    if (criteria.some((c) => !c.name.trim())) {
      setError('Every criterion needs a name.')
      return
    }
    if (criteria.some((c) => !Number.isFinite(c.maxMarks) || c.maxMarks < 1)) {
      setError('Every criterion max marks must be at least 1.')
      return
    }

    setSaving(true)
    const res = await saveEventRubric({
      eventId,
      title: title.trim() || `${eventName} Scoring`,
      numberOfJudges: Math.min(10, Math.max(1, Number(numberOfJudges) || 1)),
      criteria: criteria.map((c) => ({
        id: c.id,
        name: c.name.trim(),
        maxMarks: Math.round(Number(c.maxMarks)),
      })),
    })
    setSaving(false)

    if (!res.success) {
      setError(res.error || 'Failed to save scoring criteria.')
      return
    }

    setSuccess('Scoring criteria saved.')
    onSaved?.()
  }

  if (loading) {
    return <p className="py-8 text-center text-sm text-gray-500">Loading criteria...</p>
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="sm:col-span-2">
          <label htmlFor="rubric-title" className="block text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">
            Rubric Title
          </label>
          <Input
            id="rubric-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Finals Judging Rubric"
          />
        </div>
        <div>
          <label htmlFor="rubric-judges" className="block text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">
            Number of Judges
          </label>
          <Input
            id="rubric-judges"
            type="number"
            min={1}
            max={10}
            value={numberOfJudges}
            onChange={(e) => setNumberOfJudges(Math.min(10, Math.max(1, parseInt(e.target.value, 10) || 1)))}
          />
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Criteria</p>
          <span className="rounded-full bg-gray-900 px-3 py-0.5 text-xs font-bold text-white">
            Total: {totalMaxMarks} marks
          </span>
        </div>

        {criteria.map((c) => (
          <div key={c.id} className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5">
            <Input
              value={c.name}
              onChange={(e) => handleChange(c.id, 'name', e.target.value)}
              placeholder="Criterion name (e.g. Innovation)"
              className="flex-1 bg-white"
            />
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-xs text-gray-500">Max</span>
              <Input
                type="number"
                min={1}
                max={10000}
                value={c.maxMarks}
                onChange={(e) => handleChange(c.id, 'maxMarks', parseInt(e.target.value, 10) || 0)}
                className="w-20 bg-white text-right"
              />
            </div>
            <button
              type="button"
              onClick={() => handleRemove(c.id)}
              disabled={criteria.length === 1}
              aria-label="Remove criterion"
              className="cursor-pointer rounded-md p-2 text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}

        <Button type="button" variant="outline" onClick={handleAdd} className="w-full cursor-pointer">
          <Plus size={16} className="mr-1.5" /> Add Criterion
        </Button>
      </div>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {success && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{success}</p>}

      <Button type="button" onClick={handleSave} disabled={saving} className="w-full cursor-pointer">
        {saving ? 'Saving...' : 'Save Scoring Criteria'}
      </Button>
    </div>
  )
}
