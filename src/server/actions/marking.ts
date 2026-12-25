'use server'

import { revalidatePath } from 'next/cache'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getSession, checkEventStaff } from '@/lib/session'
import { Permission } from '@/lib/permissions'
import { logAdminAudit } from '@/lib/admin-audit'

export interface RubricCriterion {
  id: string
  name: string
  maxMarks: number
}

export interface RubricData {
  id: string
  eventId: string
  title: string
  numberOfJudges: number
  maxTotalMarks: number
  criteria: RubricCriterion[]
}

export interface ScoringEntry {
  entryId: string
  entryType: 'TEAM' | 'INDIVIDUAL'
  name: string
  subtitle?: string
  memberCount: number
  attended: boolean
  scores: Record<string, number[]>
  totalScore: number
  notes: string
  updatedAt: string | null
}

export interface LeaderboardEntry {
  rank: number
  entryId: string
  entryType: 'TEAM' | 'INDIVIDUAL'
  name: string
  subtitle?: string
  memberCount: number
  criterionAverages: Array<{ criterionId: string; name: string; average: number; maxMarks: number }>
  totalScore: number
  updatedAt: string | null
}

export interface LeaderboardData {
  eventId: string
  eventName: string
  criteriaName: string
  maxMarks: number
  numberOfJudges: number
  components: Array<{ id: string; name: string; maxMarks: number }>
  entries: LeaderboardEntry[]
  totalScored: number
}

const CriterionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1, 'Criterion name is required').max(120),
  maxMarks: z.number().int().min(1, 'Max marks must be at least 1').max(10000),
})

const SaveRubricSchema = z.object({
  eventId: z.string().cuid(),
  title: z.string().trim().min(1).max(150).default('Scoring Rubric'),
  numberOfJudges: z.number().int().min(1).max(10).default(1),
  criteria: z
    .array(CriterionSchema)
    .min(1, 'Add at least one scoring criterion')
    .max(20)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      'Duplicate criterion IDs are not allowed'
    ),
})

const SaveScoreSchema = z.object({
  eventId: z.string().cuid(),
  entryId: z.string().cuid(),
  entryType: z.enum(['TEAM', 'INDIVIDUAL']),
  scores: z.record(z.string(), z.array(z.number().min(0))),
  notes: z.string().max(500).optional(),
})

function parseCriteria(raw: Prisma.JsonValue): RubricCriterion[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const rec = item as Record<string, unknown>
      if (typeof rec.id !== 'string' || typeof rec.name !== 'string') return null
      const maxMarks = Number(rec.maxMarks)
      if (!Number.isFinite(maxMarks) || maxMarks <= 0) return null
      return { id: rec.id, name: rec.name, maxMarks }
    })
    .filter((c): c is RubricCriterion => c !== null)
}

function parseScores(raw: Prisma.JsonValue | undefined | null): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, number[]> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      result[k] = v.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0))
    }
  }
  return result
}

function computeAveragesAndTotal(
  criteria: RubricCriterion[],
  numberOfJudges: number,
  scores: Record<string, number[]>
) {
  const judges = Math.max(1, numberOfJudges)
  const criterionAverages = criteria.map((c) => {
    const vals = scores[c.id] || []
    let sum = 0
    for (let j = 0; j < judges; j++) {
      const v = Number(vals[j] ?? 0)
      sum += Number.isFinite(v) ? v : 0
    }
    const average = Math.round((sum / judges) * 100) / 100
    return { criterionId: c.id, name: c.name, average, maxMarks: c.maxMarks }
  })
  const totalScore = Math.round(criterionAverages.reduce((s, c) => s + c.average, 0) * 100) / 100
  return { criterionAverages, totalScore }
}

function revalidateMarkingPaths(eventId: string) {
  revalidatePath('/admin/marking')
  revalidatePath('/admin/marking/allocate')
  revalidatePath('/admin/liveDashboard')
  revalidatePath(`/admin/event-registrations/${eventId}`)
}

/**
 * Load an event's rubric (if configured) for Setup Criteria.
 */
export async function getEventRubric(eventId: string): Promise<{
  success: boolean
  error?: string
  rubric?: RubricData | null
}> {
  try {
    const session = await getSession()
    if (!session?.userId) return { success: false, error: 'Not authenticated' }
    if (session.role !== 'ADMIN') {
      const access = await checkEventStaff(eventId, Permission.MANAGE_SCORES)
      if (!access.allowed) return { success: false, error: 'Unauthorized' }
    }

    const row = await prisma.eventRubric.findUnique({ where: { eventId } })
    if (!row) return { success: true, rubric: null }

    return {
      success: true,
      rubric: {
        id: row.id,
        eventId: row.eventId,
        title: row.title,
        numberOfJudges: row.numberOfJudges,
        maxTotalMarks: row.maxTotalMarks,
        criteria: parseCriteria(row.criteria),
      },
    }
  } catch (err) {
    console.error('[getEventRubric] Error:', err)
    return { success: false, error: 'Failed to load scoring criteria.' }
  }
}

/**
 * Create or update an event's scoring rubric (ADMIN only).
 * Auto-calculates maxTotalMarks from criterion max marks.
 */
export async function saveEventRubric(input: z.infer<typeof SaveRubricSchema>): Promise<{
  success: boolean
  error?: string
  message?: string
  rubric?: RubricData
}> {
  try {
    const session = await getSession()
    if (!session?.userId || session.role !== 'ADMIN') {
      return { success: false, error: 'Only admins can configure scoring criteria.' }
    }

    const parsed = SaveRubricSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || 'Invalid criteria input.' }
    }

    const { eventId, title, numberOfJudges, criteria } = parsed.data
    const maxTotalMarks = criteria.reduce((sum, c) => sum + c.maxMarks, 0)

    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } })
    if (!event) return { success: false, error: 'Event not found.' }

    const saved = await prisma.$transaction(async (tx) => {
      const rubric = await tx.eventRubric.upsert({
        where: { eventId },
        create: {
          eventId,
          title,
          numberOfJudges,
          maxTotalMarks,
          criteria: criteria as unknown as Prisma.InputJsonValue,
        },
        update: {
          title,
          numberOfJudges,
          maxTotalMarks,
          criteria: criteria as unknown as Prisma.InputJsonValue,
        },
      })

      // Recalculate existing totalScores if criteria or judge count changed
      const existingScores = await tx.eventScore.findMany({ where: { rubricId: rubric.id } })
      for (const s of existingScores) {
        const { totalScore } = computeAveragesAndTotal(criteria, numberOfJudges, parseScores(s.scores))
        await tx.eventScore.update({
          where: { id: s.id },
          data: { totalScore },
        })
      }

      return rubric
    })

    await logAdminAudit({
      action: 'SCORING_RUBRIC_SAVED',
      actorId: session.userId,
      actorEmail: session.email || undefined,
      target: eventId,
      status: 'SUCCESS',
      details: { title, numberOfJudges, maxTotalMarks, criteriaCount: criteria.length },
    })

    revalidateMarkingPaths(eventId)
    return {
      success: true,
      message: 'Scoring criteria saved.',
      rubric: {
        id: saved.id,
        eventId: saved.eventId,
        title: saved.title,
        numberOfJudges: saved.numberOfJudges,
        maxTotalMarks: saved.maxTotalMarks,
        criteria,
      },
    }
  } catch (err) {
    console.error('[saveEventRubric] Error:', err)
    return { success: false, error: 'Failed to save scoring criteria.' }
  }
}

/**
 * Load everything needed to enter marks for a TEAM or INDIVIDUAL event.
 */
export async function getEventMarkingOverview(eventId: string): Promise<{
  success: boolean
  error?: string
  event?: { id: string; name: string; participationMode: 'TEAM' | 'INDIVIDUAL' }
  rubric?: RubricData | null
  entries?: ScoringEntry[]
}> {
  try {
    const session = await getSession()
    if (!session?.userId) return { success: false, error: 'Not authenticated' }
    if (session.role !== 'ADMIN') {
      const access = await checkEventStaff(eventId, Permission.MANAGE_SCORES)
      if (!access.allowed) return { success: false, error: 'Unauthorized for this event.' }
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true, participationMode: true },
    })
    if (!event) return { success: false, error: 'Event not found.' }

    const rubricRow = await prisma.eventRubric.findUnique({ where: { eventId } })
    const rubric: RubricData | null = rubricRow
      ? {
          id: rubricRow.id,
          eventId: rubricRow.eventId,
          title: rubricRow.title,
          numberOfJudges: rubricRow.numberOfJudges,
          maxTotalMarks: rubricRow.maxTotalMarks,
          criteria: parseCriteria(rubricRow.criteria),
        }
      : null

    const scoreRows = await prisma.eventScore.findMany({ where: { eventId } })
    const scoreByTeam = new Map(scoreRows.filter((s) => s.teamId).map((s) => [s.teamId!, s]))
    const scoreByUser = new Map(scoreRows.filter((s) => s.userId).map((s) => [s.userId!, s]))

    let entries: ScoringEntry[] = []

    if (event.participationMode === 'TEAM') {
      const teams = await prisma.team.findMany({
        where: { eventId, status: { in: ['OPEN', 'DRAFT', 'LOCKED'] } },
        include: { members: { select: { attended: true } } },
        orderBy: { nameNormalized: 'asc' },
      })

      entries = teams.map((team) => {
        const s = scoreByTeam.get(team.id)
        return {
          entryId: team.id,
          entryType: 'TEAM',
          name: team.name,
          subtitle: team.teamCode,
          memberCount: team.members.length,
          attended: team.members.some((m) => m.attended),
          scores: parseScores(s?.scores),
          totalScore: s ? Number(s.totalScore) : 0,
          notes: s?.notes || '',
          updatedAt: s?.updatedAt.toISOString() || null,
        }
      })
    } else {
      const regs = await prisma.eventRegistration.findMany({
        where: { eventId },
        include: {
          user: { select: { id: true, firstName: true, lastName: true, shacklesId: true } },
        },
        orderBy: { createdAt: 'asc' },
      })

      entries = regs.map((reg) => {
        const s = scoreByUser.get(reg.userId)
        return {
          entryId: reg.userId,
          entryType: 'INDIVIDUAL',
          name: `${reg.user.firstName} ${reg.user.lastName}`.trim(),
          subtitle: reg.user.shacklesId || undefined,
          memberCount: 1,
          attended: reg.attended,
          scores: parseScores(s?.scores),
          totalScore: s ? Number(s.totalScore) : 0,
          notes: s?.notes || '',
          updatedAt: s?.updatedAt.toISOString() || null,
        }
      })
    }

    return {
      success: true,
      event: {
        id: event.id,
        name: event.name,
        participationMode: event.participationMode,
      },
      rubric,
      entries,
    }
  } catch (err) {
    console.error('[getEventMarkingOverview] Error:', err)
    return { success: false, error: 'Failed to load marking data.' }
  }
}

/**
 * Save scores for one team or individual participant.
 * Validates bounds [0, criterion.maxMarks] and computes totalScore server-side.
 */
export async function saveEventScore(input: z.infer<typeof SaveScoreSchema>): Promise<{
  success: boolean
  error?: string
  totalScore?: number
}> {
  try {
    const session = await getSession()
    if (!session?.userId) return { success: false, error: 'Not authenticated' }

    const parsed = SaveScoreSchema.safeParse(input)
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0]?.message || 'Invalid score input.' }
    }

    const { eventId, entryId, entryType, scores, notes } = parsed.data

    if (session.role !== 'ADMIN') {
      const access = await checkEventStaff(eventId, Permission.MANAGE_SCORES)
      if (!access.allowed) return { success: false, error: 'Unauthorized for this event.' }
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, participationMode: true },
    })
    if (!event) return { success: false, error: 'Event not found.' }
    if (event.participationMode !== entryType) {
      return {
        success: false,
        error: `Score entry type must be ${event.participationMode} for this event.`,
      }
    }

    const rubric = await prisma.eventRubric.findUnique({ where: { eventId } })
    if (!rubric) return { success: false, error: 'Scoring criteria not configured for this event.' }

    const criteria = parseCriteria(rubric.criteria)
    const sanitizedScores: Record<string, number[]> = {}

    for (const c of criteria) {
      const rawVals = scores[c.id] || []
      const cleaned: number[] = []
      for (let j = 0; j < rubric.numberOfJudges; j++) {
        const val = Number(rawVals[j] ?? 0)
        if (!Number.isFinite(val) || val < 0 || val > c.maxMarks) {
          return {
            success: false,
            error: `"${c.name}" marks must be between 0 and ${c.maxMarks}.`,
          }
        }
        cleaned.push(Math.round(val * 100) / 100)
      }
      sanitizedScores[c.id] = cleaned
    }

    // Verify target belongs to this event
    if (entryType === 'TEAM') {
      const team = await prisma.team.findUnique({
        where: { id: entryId },
        select: { id: true, eventId: true },
      })
      if (!team || team.eventId !== eventId) {
        return { success: false, error: 'Team not found in this event.' }
      }
    } else {
      const reg = await prisma.eventRegistration.findUnique({
        where: { userId_eventId: { userId: entryId, eventId } },
        select: { id: true },
      })
      if (!reg) {
        return { success: false, error: 'Participant not registered for this event.' }
      }
    }

    const { totalScore } = computeAveragesAndTotal(criteria, rubric.numberOfJudges, sanitizedScores)

    const existing = await prisma.eventScore.findFirst({
      where: entryType === 'TEAM' ? { eventId, teamId: entryId } : { eventId, userId: entryId },
      select: { id: true },
    })

    if (existing) {
      await prisma.eventScore.update({
        where: { id: existing.id },
        data: {
          rubricId: rubric.id,
          scores: sanitizedScores as unknown as Prisma.InputJsonValue,
          totalScore,
          notes: notes?.trim() || null,
          updatedBy: session.userId,
        },
      })
    } else {
      await prisma.eventScore.create({
        data: {
          eventId,
          rubricId: rubric.id,
          teamId: entryType === 'TEAM' ? entryId : null,
          userId: entryType === 'INDIVIDUAL' ? entryId : null,
          scores: sanitizedScores as unknown as Prisma.InputJsonValue,
          totalScore,
          notes: notes?.trim() || null,
          updatedBy: session.userId,
        },
      })
    }

    await logAdminAudit({
      action: 'EVENT_SCORE_SAVED',
      actorId: session.userId,
      actorEmail: session.email || undefined,
      target: entryId,
      status: 'SUCCESS',
      details: { eventId, entryType, totalScore },
    })

    revalidateMarkingPaths(eventId)
    return { success: true, totalScore }
  } catch (err) {
    console.error('[saveEventScore] Error:', err)
    return { success: false, error: 'Failed to save score.' }
  }
}

/**
 * Ranked leaderboard for both TEAM and INDIVIDUAL events.
 */
export async function getLeaderboardData(eventId: string): Promise<{
  success: boolean
  error?: string
  leaderboard?: LeaderboardData
}> {
  try {
    const session = await getSession()
    if (!session?.userId) return { success: false, error: 'Not authenticated' }
    if (session.role !== 'ADMIN') {
      const access = await checkEventStaff(eventId, Permission.MANAGE_SCORES)
      if (!access.allowed) return { success: false, error: 'Unauthorized for this event.' }
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true, participationMode: true },
    })
    if (!event) return { success: false, error: 'Event not found.' }

    const rubric = await prisma.eventRubric.findUnique({ where: { eventId } })
    if (!rubric) {
      return {
        success: true,
        leaderboard: {
          eventId: event.id,
          eventName: event.name,
          criteriaName: 'Not Configured',
          maxMarks: 0,
          numberOfJudges: 1,
          components: [],
          entries: [],
          totalScored: 0,
        },
      }
    }

    const criteria = parseCriteria(rubric.criteria)
    const scoreRows = await prisma.eventScore.findMany({
      where: { eventId },
      include: {
        team: { select: { id: true, name: true, teamCode: true, members: { select: { id: true } } } },
        user: { select: { id: true, firstName: true, lastName: true, shacklesId: true } },
      },
      orderBy: [{ totalScore: 'desc' }, { updatedAt: 'asc' }],
    })

    const entries: LeaderboardEntry[] = scoreRows.map((row, idx) => {
      const parsedScores = parseScores(row.scores)
      const { criterionAverages, totalScore } = computeAveragesAndTotal(
        criteria,
        rubric.numberOfJudges,
        parsedScores
      )

      if (row.team) {
        return {
          rank: idx + 1,
          entryId: row.team.id,
          entryType: 'TEAM',
          name: row.team.name,
          subtitle: row.team.teamCode,
          memberCount: row.team.members.length,
          criterionAverages,
          totalScore,
          updatedAt: row.updatedAt.toISOString(),
        }
      }

      return {
        rank: idx + 1,
        entryId: row.userId || row.id,
        entryType: 'INDIVIDUAL',
        name: row.user ? `${row.user.firstName} ${row.user.lastName}`.trim() : 'Participant',
        subtitle: row.user?.shacklesId || undefined,
        memberCount: 1,
        criterionAverages,
        totalScore,
        updatedAt: row.updatedAt.toISOString(),
      }
    })

    return {
      success: true,
      leaderboard: {
        eventId: event.id,
        eventName: event.name,
        criteriaName: rubric.title,
        maxMarks: rubric.maxTotalMarks,
        numberOfJudges: rubric.numberOfJudges,
        components: criteria.map((c) => ({ id: c.id, name: c.name, maxMarks: c.maxMarks })),
        entries,
        totalScored: entries.length,
      },
    }
  } catch (err) {
    console.error('[getLeaderboardData] Error:', err)
    return { success: false, error: 'Failed to load leaderboard.' }
  }
}
