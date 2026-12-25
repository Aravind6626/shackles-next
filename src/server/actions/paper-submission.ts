'use server'

import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getSession } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { PaperSelectionStatus } from '@prisma/client'
import { createRateLimiter } from '@/lib/rate-limit'
import {
  sendPaperSelectionResultEmail,
} from '@/server/services/email.service'

// — Helpers ——————————————————————————————————————————————————

const IdSchema = z.string().trim().min(1, 'Invalid identifier').max(64, 'Invalid identifier')

const UpdateSelectionStatusSchema = z.object({
  submissionId: IdSchema,
  eventId: IdSchema,
  status: z.enum(['SELECTED', 'REJECTED', 'PENDING']),
  note: z.string().trim().max(1000, 'Selection note is too long').optional(),
})

const PublishSelectionResultsSchema = z.object({
  eventId: IdSchema,
  presentationDeadline: z.string().trim().min(1).max(64).optional(),
  resend: z.boolean().optional(),
})

const DeadlineSchema = z.object({
  eventId: IdSchema,
  deadline: z.string().trim().min(1, 'Deadline is required').max(64),
})

const publishSelectionRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'action:paper:publish-selection-results',
})

function parseDeadline(raw: string): Date | null {
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return null
  const year = date.getUTCFullYear()
  if (year < 2000 || year > 3000) return null
  return date
}

export async function assertAdminOrCoordinator(eventId: string) {
  const session = await getSession()
  if (!session?.userId) {
    return { error: 'Authentication required', session: null }
  }

  if (!IdSchema.safeParse(eventId).success) {
    return { error: 'Invalid event ID', session: null }
  }

  // ADMIN always allowed
  if (session.role === 'ADMIN') {
    return { error: null, session }
  }

  // COORDINATOR must be assigned to this event
  if (session.role === 'COORDINATOR') {
    const assignment = await prisma.eventStaffAssignment.findFirst({
      where: {
        eventId,
        userId: session.userId,
        staffRole: 'COORDINATOR',
      },
      select: { id: true },
    })

    if (assignment) {
      return { error: null, session }
    }
  }

  return { error: 'Insufficient permissions', session: null }
}


// — Admin/Coordinator Actions ————————————————————————————————

/**
 * Get all paper submissions for an event
 */
export async function getPaperSubmissions(eventId: string) {
  const eventIdResult = IdSchema.safeParse(eventId)
  if (!eventIdResult.success) {
    return { success: false, error: 'Invalid event ID' }
  }

  const auth = await assertAdminOrCoordinator(eventIdResult.data)
  if (auth.error) {
    return { success: false, error: auth.error }
  }

  const submissions = await prisma.paperSubmission.findMany({
    where: { eventId: eventIdResult.data },
    include: {
      team: {
        select: {
          id: true,
          name: true,
          teamCode: true,
          memberCount: true,
          leaderUserId: true,
          leader: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  })

  return { success: true, submissions }
}

/**
 * Update selection status for a single submission
 */
export async function updateSelectionStatus(input: unknown) {
  const parsed = UpdateSelectionStatusSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Invalid input' }
  }

  const { submissionId, eventId, status, note } = parsed.data
  const auth = await assertAdminOrCoordinator(eventId)
  if (auth.error) {
    return { success: false, error: auth.error }
  }

  const submission = await prisma.paperSubmission.findUnique({
    where: { id: submissionId },
    select: { id: true, eventId: true },
  })

  if (!submission || submission.eventId !== eventId) {
    return { success: false, error: 'Submission not found' }
  }

  await prisma.paperSubmission.update({
    where: { id: submissionId },
    data: {
      selectionStatus: status as PaperSelectionStatus,
      selectedAt: status === 'PENDING' ? null : new Date(),
      selectedBy: status === 'PENDING' ? null : auth.session!.userId,
      selectionNote: note || null,
    },
  })

  revalidatePath(`/admin/paper-submissions/${eventId}`)
  return { success: true, message: `Team marked as ${status}` }
}

/**
 * Publish selection results - sends emails to ALL teams with their status
 */
export async function publishSelectionResults(input: unknown) {
  const parsed = PublishSelectionResultsSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Invalid input' }
  }

  const { eventId, presentationDeadline: presentationDeadlineRaw, resend } = parsed.data
  const auth = await assertAdminOrCoordinator(eventId)
  if (auth.error) {
    return { success: false, error: auth.error }
  }

  const presentationDeadline = presentationDeadlineRaw
    ? parseDeadline(presentationDeadlineRaw)
    : null

  if (presentationDeadlineRaw && !presentationDeadline) {
    return { success: false, error: 'Invalid presentation deadline date' }
  }

  const rateLimit = await publishSelectionRateLimiter.limit(
    `publish:${auth.session!.userId}:${eventId}`
  )
  if (!rateLimit.success) {
    return {
      success: false,
      error: 'Too many publish attempts for this event. Please wait before trying again.',
    }
  }

  // Only notify submissions that haven't already been emailed unless explicitly resending.
  const submissions = await prisma.paperSubmission.findMany({
    where: {
      eventId,
      selectionStatus: { not: 'PENDING' },
      ...(resend ? {} : { resultNotifiedAt: null }),
    },
    include: {
      team: {
        select: {
          id: true,
          teamCode: true,
          name: true,
          members: {
            select: {
              memberRole: true,
              user: {
                select: {
                  email: true,
                  firstName: true,
                },
              },
            },
          },
        },
      },
      event: {
        select: { name: true },
      },
    },
  })

  if (submissions.length === 0) {
    return { success: false, error: 'No unnotified reviewed submissions to publish' }
  }

  // Update presentation deadline for selected teams
  if (presentationDeadline) {
    await prisma.paperSubmission.updateMany({
      where: {
        eventId,
        selectionStatus: 'SELECTED',
      },
      data: {
        presentationDeadline,
      },
    })
  }

  // Mark notified timestamp before dispatching emails to guard against duplicate sends.
  const notifiedAt = new Date()
  await prisma.paperSubmission.updateMany({
    where: { id: { in: submissions.map((s) => s.id) } },
    data: { resultNotifiedAt: notifiedAt },
  })

  // Send emails to all team members
  const emailPromises: Promise<any>[] = []

  for (const submission of submissions) {
    for (const member of submission.team.members) {
      emailPromises.push(
        sendPaperSelectionResultEmail({
          memberEmail: member.user.email,
          memberName: member.user.firstName,
          teamId: submission.team.id,
          teamName: submission.team.name,
          eventName: submission.event.name,
          selectionStatus: submission.selectionStatus as 'SELECTED' | 'REJECTED',
          selectionNote: submission.selectionNote,
          presentationDeadline:
            submission.selectionStatus === 'SELECTED' ? presentationDeadline : null,
          isLeader: member.memberRole === 'LEADER',
        })
      )
    }
  }

  await Promise.allSettled(emailPromises)

  revalidatePath(`/admin/paper-submissions/${eventId}`)
  revalidatePath('/userDashboard')

  return {
    success: true,
    message: `Selection results published. Emails sent to ${submissions.length} teams.`,
  }
}

/**
 * Set abstract deadline for all submissions of an event
 */
export async function setAbstractDeadline(input: unknown) {
  const parsed = DeadlineSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Invalid input' }
  }

  const { eventId } = parsed.data
  const auth = await assertAdminOrCoordinator(eventId)
  if (auth.error) {
    return { success: false, error: auth.error }
  }

  const deadline = parseDeadline(parsed.data.deadline)
  if (!deadline) {
    return { success: false, error: 'Invalid deadline date' }
  }

  await prisma.paperSubmission.updateMany({
    where: { eventId },
    data: { abstractDeadline: deadline },
  })

  revalidatePath(`/admin/paper-submissions/${eventId}`)
  return { success: true, message: 'Abstract deadline updated' }
}

/**
 * Set presentation deadline for selected teams
 */
export async function setPresentationDeadline(input: unknown) {
  const parsed = DeadlineSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || 'Invalid input' }
  }

  const { eventId } = parsed.data
  const auth = await assertAdminOrCoordinator(eventId)
  if (auth.error) {
    return { success: false, error: auth.error }
  }

  const deadline = parseDeadline(parsed.data.deadline)
  if (!deadline) {
    return { success: false, error: 'Invalid deadline date' }
  }

  await prisma.paperSubmission.updateMany({
    where: {
      eventId,
      selectionStatus: 'SELECTED',
    },
    data: { presentationDeadline: deadline },
  })

  revalidatePath(`/admin/paper-submissions/${eventId}`)
  return { success: true, message: 'Presentation deadline updated' }
}
