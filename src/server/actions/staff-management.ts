'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { hash } from 'bcryptjs'
import { BCRYPT_ROUNDS } from '@/lib/crypto-config'
import { prisma } from '@/lib/prisma'
import { Role, StaffRole } from '@prisma/client'
import { getActiveYear } from '@/lib/edition'
import { logAdminAudit } from '@/lib/admin-audit'
import { executeSafeAction, PublicActionError } from '@/lib/safe-action'

import { indianPhoneSchema } from '@/lib/validation/phone'

// ===== Validation Schemas =====

const CreateStaffUserSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128, 'Password must be at most 128 characters'),
  firstName: z.string().min(1, 'First name required'),
  lastName: z.string().min(1, 'Last name required'),
  phone: indianPhoneSchema,
  role: z.enum(['COORDINATOR', 'VOLUNTEER'], {
    message: 'Role must be COORDINATOR or VOLUNTEER',
  }),
})

const AssignStaffToEventSchema = z.object({
  userId: z.string().cuid('Invalid user ID'),
  eventId: z.string().cuid('Invalid event ID'),
  staffRole: z.enum(['COORDINATOR', 'VOLUNTEER']).optional(),
})

const RemoveStaffFromEventSchema = z.object({
  userId: z.string().cuid('Invalid user ID'),
  eventId: z.string().cuid('Invalid event ID'),
})

const DeleteStaffUserSchema = z.object({
  userId: z.string().cuid('Invalid user ID'),
})

function revalidateVolunteerPaths() {
  revalidatePath('/admin/staff-management')
  revalidatePath('/staff/volunteerDashboard')
  revalidatePath('/staff/coordinatorDashboard')
}

// ===== Staff Creation =====

export async function createStaffUser(input: z.infer<typeof CreateStaffUserSchema>) {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    // Validate input
    const validated = CreateStaffUserSchema.parse(input)

    const { password, firstName, lastName, phone, role } = validated
    const email = validated.email.trim().toLowerCase()

    // Check if email already exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    })

    if (existingUser) {
      throw new PublicActionError('Email already in use')
    }

    // Hash password
    const hashedPassword = await hash(password, BCRYPT_ROUNDS)

    // Create user with staff role
    const staffUser = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        firstName,
        lastName,
        phone,
        role: role as Role,
        // Required fields (use defaults for volunteer/coordinator accounts)
        collegeName: 'Volunteer',
        collegeLoc: 'Event',
        department: 'Operations',
        yearOfStudy: 'Volunteer',
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        role: true,
      },
    })

    // Log audit
    await logAdminAudit({
      action: 'CREATE_VOLUNTEER_USER',
      target: staffUser.id,
      details: { message: `Created ${role} user: ${email}` },
      actorId: session.userId,
    })

    revalidateVolunteerPaths()

    return {
      staff: staffUser,
      message: `${role === 'VOLUNTEER' ? 'Volunteer' : 'Coordinator'} account created successfully`,
    }
  })
}

// ===== Event Assignment =====

export async function assignStaffToEvent(input: z.infer<typeof AssignStaffToEventSchema>) {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    // Validate input
    const validated = AssignStaffToEventSchema.parse(input)

    const { userId, eventId, staffRole: providedRole } = validated

    // Verify user exists and is staff
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true },
    })

    if (!user) {
      throw new PublicActionError('User not found')
    }

    if (user.role !== 'COORDINATOR' && user.role !== 'VOLUNTEER') {
      throw new PublicActionError('User is not a staff member')
    }

    // Derive staffRole strictly from the user's authoritative role in the database.
    const staffRole = user.role as StaffRole
    if (providedRole && providedRole !== staffRole) {
      throw new PublicActionError(`Role mismatch: user is ${staffRole}, cannot assign as ${providedRole}`)
    }

    // Verify event exists and is active for the current year
    const activeYear = getActiveYear()
    const event = await prisma.event.findFirst({
      where: { id: eventId, year: activeYear, isActive: true },
      select: { id: true, name: true },
    })

    if (!event) {
      throw new PublicActionError('Event not found or not active for the current year')
    }

    // Check if already assigned
    const existing = await prisma.eventStaffAssignment.findFirst({
      where: {
        userId,
        eventId,
      },
    })

    if (existing) {
      throw new PublicActionError('Staff already assigned to this event')
    }

    // Create assignment
    const assignment = await prisma.eventStaffAssignment.create({
      data: {
        userId,
        eventId,
        staffRole: staffRole as StaffRole,
      },
      include: {
        user: { select: { email: true, firstName: true, lastName: true } },
        event: { select: { name: true } },
      },
    })

    // Log audit
    await logAdminAudit({
      action: 'ASSIGN_VOLUNTEER_TO_EVENT',
      target: assignment.id,
      details: { message: `Assigned ${user.email} as ${staffRole} to event ${event.name}` },
      actorId: session.userId,
    })

    revalidateVolunteerPaths()

    return {
      assignment: {
        ...assignment,
        eventName: event.name,
      },
      isKitEvent: event.name === 'KIT DISTRIBUTION',
      message: `${user.email} assigned to ${event.name} as ${staffRole}`,
    }
  })
}

// ===== Remove Assignment =====

export async function removeStaffFromEvent(input: z.infer<typeof RemoveStaffFromEventSchema>) {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    // Validate input
    const validated = RemoveStaffFromEventSchema.parse(input)

    const { userId, eventId } = validated

    // Verify assignment exists
    const assignment = await prisma.eventStaffAssignment.findFirst({
      where: { userId, eventId },
      include: {
        user: { select: { email: true } },
        event: { select: { name: true } },
      },
    })

    if (!assignment) {
      throw new PublicActionError('Assignment not found')
    }

    // Delete assignment
    await prisma.eventStaffAssignment.deleteMany({
      where: { userId, eventId },
    })

    // Log audit
    await logAdminAudit({
      action: 'REMOVE_VOLUNTEER_FROM_EVENT',
      target: userId,
      details: { message: `Removed ${assignment.user.email} from event: ${assignment.event.name}` },
      actorId: session.userId,
    })

    revalidateVolunteerPaths()

    return {
      message: `${assignment.user.email} removed from ${assignment.event.name}`,
    }
  })
}

// ===== Delete Volunteer/Coordinator Account =====

export async function deleteStaffUser(input: z.infer<typeof DeleteStaffUserSchema>) {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    const { userId } = DeleteStaffUserSchema.parse(input)

    if (userId === session.userId) {
      throw new PublicActionError('Cannot delete your own admin account')
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true },
    })

    if (!user) {
      throw new PublicActionError('Volunteer account not found')
    }

    if (user.role !== 'COORDINATOR' && user.role !== 'VOLUNTEER') {
      throw new PublicActionError('Only volunteer or coordinator accounts can be deleted here')
    }

    await prisma.$transaction(async (tx) => {
      await tx.eventStaffAssignment.deleteMany({ where: { userId } })
      await tx.user.delete({ where: { id: userId } })
    })

    await logAdminAudit({
      action: 'DELETE_VOLUNTEER_USER',
      target: userId,
      details: { message: `Deleted ${user.role} account: ${user.email}` },
      actorId: session.userId,
    })

    revalidateVolunteerPaths()

    return {
      message: `${user.email} deleted successfully`,
    }
  })
}

// ===== List Functions =====

export async function listStaffUsers() {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    const staff = await prisma.user.findMany({
      where: {
        role: { in: ['COORDINATOR', 'VOLUNTEER'] },
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        role: true,
        createdAt: true,
        staffAssignments: {
          include: {
            event: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    return { staff }
  })
}

export async function listAvailableEvents() {
  return executeSafeAction({ roles: [Role.ADMIN] }, async () => {
    const activeYear = getActiveYear()
    const events = await prisma.event.findMany({
      where: {
        year: activeYear,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        date: true,
        type: true,
      },
      orderBy: { date: 'asc' },
    })

    return { events }
  })
}
