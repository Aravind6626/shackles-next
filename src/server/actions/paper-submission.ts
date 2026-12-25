'use server'

import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getSession } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { PaperSelectionStatus } from '@prisma/client'
import { createRateLimiter } from '@/lib/rate-limit'
import { logAdminAudit } from '@/lib/admin-audit'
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

  await logAdminAudit({
    action: 'PAPER_SELECTION_STATUS_UPDATED',
    actorId: auth.session!.userId,
    actorEmail: auth.session!.email || undefined,
    target: submissionId,
    status: 'SUCCESS',
    details: { eventId, selectionStatus: status },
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

  // Send emails per submission and only stamp resultNotifiedAt for submissions
  // where at least one delivery succeeded (avoid permanently masking total SMTP outages).
  const notifiedAt = new Date()
  const succeededSubmissionIds: string[] = []
  let failedEmailCount = 0

  for (const submission of submissions) {
    const memberResults = await Promise.allSettled(
      submission.team.members.map((member) =>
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
    )

    let submissionDelivered = false
    for (const res of memberResults) {
      if (res.status === 'fulfilled' && res.value?.success !== false) {
        submissionDelivered = true
      } else {
        failedEmailCount += 1
      }
    }
    if (submissionDelivered) {
      succeededSubmissionIds.push(submission.id)
    }
  }

  if (succeededSubmissionIds.length > 0) {
    await prisma.paperSubmission.updateMany({
      where: { id: { in: succeededSubmissionIds } },
      data: { resultNotifiedAt: notifiedAt },
    })
  }

  await logAdminAudit({
    action: 'PAPER_SELECTION_RESULTS_PUBLISHED',
    actorId: auth.session!.userId,
    actorEmail: auth.session!.email || undefined,
    target: eventId,
    status: failedEmailCount > 0 && succeededSubmissionIds.length === 0 ? 'FAILED' : 'SUCCESS',
    details: {
      totalSubmissions: submissions.length,
      notifiedSubmissions: succeededSubmissionIds.length,
      failedEmails: failedEmailCount,
      resend: Boolean(resend),
    },
  })

  revalidatePath(`/admin/paper-submissions/${eventId}`)
  revalidatePath('/userDashboard')

  if (succeededSubmissionIds.length === 0) {
    return {
      success: false,
      error: 'Failed to deliver result emails. No teams were marked as notified; please retry.',
    }
  }

  return {
    success: true,
    message:
      failedEmailCount > 0
        ? `Published to ${succeededSubmissionIds.length}/${submissions.length} teams (${failedEmailCount} email deliveries failed).`
        : `Selection results published. Emails sent to ${succeededSubmissionIds.length} teams.`,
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
