'use server'

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getActiveYear } from "@/lib/edition";
import { logAdminAudit } from "@/lib/admin-audit";
import { getSession, checkCanManageRegistrations, checkEventStaff } from "@/lib/session";
import { createRateLimiter } from "@/lib/rate-limit";
import {
  bulkRegisterTeamByShacklesIds,
  normalizeShacklesId,
  normalizeTeamName,
  validateTeamName,
  generateUniqueJoinCode,
  generateUniqueTeamCode,
} from "@/server/services/team-registration.service";
import { canAccessEventCategory } from "@/server/services/registration-helpers.service";
import { runSerializableTransaction } from "@/server/services/transaction.service";
import { decodeQrPayload } from "@/server/services/qr.service";
import { processQRScan } from "@/server/services/qr-management.service";
import { executeSafeAction, PublicActionError } from "@/lib/safe-action";
import { Permission } from "@/lib/permissions";
import { Prisma, Role, TeamMemberRole, TeamStatus } from "@prisma/client";

type SessionContext = NonNullable<Awaited<ReturnType<typeof getSession>>>;

export type ScannerScanResponse = {
  success: boolean;
  userId?: string;
  shacklesId?: string;
  userName?: string;
  message?: string;
  error?: string;
  registeredEvents?: Array<{ id: string; name: string; type: string | null; attended: boolean }>;
  availableEvents?: Array<{
    id: string;
    name: string;
    type: string | null;
    participationMode?: string;
    minTeamSize?: number | null;
    maxTeamSize?: number | null;
  }>;
};

async function getActiveEventById(eventId: string) {
  return prisma.event.findFirst({
    where: { id: eventId, year: getActiveYear(), isActive: true },
    select: { id: true, name: true, participationMode: true },
  });
}

async function getActiveEventByName(eventName: string) {
  const normalizedName = eventName.trim();
  if (!normalizedName) return null;
  return prisma.event.findFirst({
    where: {
      name: { equals: normalizedName, mode: "insensitive" },
      year: getActiveYear(),
      isActive: true,
    },
    select: { id: true, name: true, participationMode: true },
  });
}

async function assertEventStaffAccess(eventId: string, permission: Permission) {
  const event = await getActiveEventById(eventId);
  if (!event) {
    throw new PublicActionError("Event not found for the active year.");
  }
  const access = await checkEventStaff(event.id, permission);
  if (!access.allowed) {
    throw new PublicActionError(access.error || "Not authorized for this event.");
  }
  return event;
}

/**
 * Kit issuance is a global station operation, but non-admin staff must still be
 * assigned to a kit station event (either the supplied event or KIT DISTRIBUTION).
 */
async function assertKitStationAccess(session: SessionContext, eventId?: string) {
  if (session.role === Role.ADMIN) return;

  const event = eventId
    ? await getActiveEventById(eventId)
    : await prisma.event.findFirst({
        where: {
          name: { equals: "KIT DISTRIBUTION", mode: "insensitive" },
          year: getActiveYear(),
          isActive: true,
        },
        select: { id: true, name: true, participationMode: true },
      });

  if (!event) {
    throw new PublicActionError(eventId ? "Event not found for the active year." : "No active kit distribution station found.");
  }

  const access = await checkEventStaff(event.id, Permission.SCAN_KIT);
  if (!access.allowed) {
    throw new PublicActionError(access.error || "Not authorized for kit distribution.");
  }
}

// --- 1. SCAN LOGIC (For Volunteers) ---
// Input: Scanned QR Token string
// Output: Safe User Details + Event Status
export async function scanParticipantQR(token: string, eventId?: string) {
  return executeSafeAction({ permission: Permission.SCAN_KIT }, async (session) => {
    await assertKitStationAccess(session, eventId);
    const activeYear = getActiveYear();
    const decoded = decodeQrPayload(token);
    if (decoded.type !== "USER") {
      throw new PublicActionError("Invalid QR type. Must be a user QR.");
    }
    if (decoded.y !== activeYear) {
      throw new PublicActionError(`QR code is from ${decoded.y}, not the active year (${activeYear}).`);
    }

    const user = await prisma.user.findUnique({
      where: { qrToken: decoded.uid },
      include: {
        payment: { select: { status: true, year: true } },
        registrations: {
          include: { event: true },
        },
      },
    });

    if (!user) {
      throw new PublicActionError("Invalid QR Code");
    }
    if (user.qrTokenExpiry && user.qrTokenExpiry.getTime() < Date.now()) {
      throw new PublicActionError("QR Code has expired");
    }
    if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
      throw new PublicActionError("Payment not verified for the current year");
    }

    return {
      id: user.id,
      shacklesId: user.shacklesId,
      firstName: user.firstName,
      role: user.role,
      kitStatus: user.kitStatus,
      registrationType: user.registrationType,
      events: user.registrations.map((r: any) => ({
        eventName: r.event.name,
        attended: r.attended,
        teamName: r.teamName,
        memberRole: r.memberRole,
      })),
    };
  });
}

// --- 2. KIT DISTRIBUTION ---
export async function updateKitStatus(userId: string, eventId?: string) {
  return executeSafeAction({ permission: Permission.SCAN_KIT }, async (session) => {
    await assertKitStationAccess(session, eventId);
    const activeYear = getActiveYear();

    await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          kitStatus: true,
          payment: { select: { status: true, year: true } },
        },
      });
      if (!user) throw new PublicActionError("Participant not found.");
      if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        throw new PublicActionError("Only payment-verified participants can receive a kit.");
      }

      const updated = await tx.user.updateMany({
        where: { id: userId, kitStatus: "PENDING" },
        data: {
          kitStatus: "ISSUED",
          kitIssuedAt: new Date(),
          kitIssuedBy: session.userId,
        },
      });
      if (updated.count === 0) {
        throw new PublicActionError("Kit has already been issued to this participant.");
      }
    });

    await logAdminAudit({
      action: "KIT_ISSUED",
      actorId: session.userId,
      actorEmail: session.email || undefined,
      target: userId,
      status: "SUCCESS",
      details: { userId },
    });

    revalidatePath("/admin");
    return { message: "Kit Issued Successfully" };
  });
}

export async function getKitsIssuedCount(eventId?: string) {
  return executeSafeAction({ permission: Permission.SCAN_KIT }, async (session) => {
    await assertKitStationAccess(session, eventId);
    const count = await prisma.user.count({
      where: {
        kitStatus: "ISSUED",
      },
    });
    return { count };
  });
}

export async function getScannerJoinableTeams(input: {
  eventName: string;
  query?: string;
}) {
  try {
    const session = await getSession();
    if (!session?.userId) {
      return [] as Array<{
        id: string;
        name: string;
        teamCode: string;
        memberCount: number;
        maxTeamSize: number;
        hasCapacity: boolean;
      }>;
    }

    const activeYear = getActiveYear();
    const normalizedEventName = input.eventName.trim();
    const trimmedQuery = (input.query || '').trim();
    const normalizedQuery = trimmedQuery.toLowerCase();
    const normalizedCodeQuery = trimmedQuery.toUpperCase();

    if (!normalizedEventName) {
      return [] as Array<{
        id: string;
        name: string;
        teamCode: string;
        memberCount: number;
        maxTeamSize: number;
        hasCapacity: boolean;
      }>;
    }

    const event = await prisma.event.findFirst({
      where: {
        name: { equals: normalizedEventName, mode: 'insensitive' },
        year: activeYear,
        isActive: true,
        participationMode: 'TEAM',
      },
      select: {
        id: true,
        teamMaxSize: true,
      },
    });

    if (!event) return [];

    const staffAccess = await checkEventStaff(event.id, Permission.ONSPOT_TEAM_REG);
    if (!staffAccess.allowed) return [];

    const teams = await prisma.team.findMany({
      where: {
        eventId: event.id,
        status: 'OPEN',
        ...(normalizedQuery
          ? {
              OR: [
                { nameNormalized: { contains: normalizedQuery } },
                { teamCode: { contains: normalizedCodeQuery } },
              ],
            }
          : {}),
      },
      orderBy: [{ memberCount: 'desc' }, { createdAt: 'asc' }],
      take: 10,
      select: {
        id: true,
        name: true,
        teamCode: true,
        memberCount: true,
      },
    });

    const maxTeamSize = event.teamMaxSize ?? 4;

    return teams.map((team: any) => ({
      id: team.id,
      name: team.name,
      teamCode: team.teamCode,
      memberCount: team.memberCount,
      maxTeamSize,
      hasCapacity: team.memberCount < maxTeamSize,
    }));
  } catch (error) {
    console.error('[getScannerJoinableTeams] failed:', error);
    return [];
  }
}

function selectedStationId(eventName: string) {
  return `SCANNER:${eventName.trim().toUpperCase().replace(/\s+/g, "_")}`;
}

export async function validateTeamRegistration(input: {
  eventName: string;
  teamName: string;
  memberShacklesIds: string[];
  leaderShacklesId?: string;
  operationId?: string;
}) {
  const session = await getSession();
  if (!session?.userId) {
    return { success: false, reason: "UNAUTHORIZED", error: "Unauthorized access" };
  }

  const event = await getActiveEventByName(input.eventName);
  if (!event) {
    return { success: false, reason: "EVENT_NOT_FOUND", error: "Event not found." };
  }
  const access = await checkEventStaff(event.id, Permission.ONSPOT_TEAM_REG);
  if (!access.allowed) {
    return { success: false, reason: "UNAUTHORIZED", error: access.error || "Unauthorized access" };
  }

  let validationResult: Awaited<ReturnType<typeof bulkRegisterTeamByShacklesIds>> | null = null;

  try {
    await prisma.$transaction(async (tx: any) => {
      validationResult = await bulkRegisterTeamByShacklesIds({
        db: tx,
        eventName: input.eventName,
        teamName: input.teamName,
        shacklesIds: Array.isArray(input.memberShacklesIds) ? input.memberShacklesIds : [],
        leaderShacklesId: input.leaderShacklesId || input.memberShacklesIds?.[0] || "",
        stationId: selectedStationId(input.eventName),
        operationId: input.operationId,
        lockTeam: false,
        markAttended: false,
      });

      // Force rollback for dry-run validation.
      throw new Error("SCANNER_DRY_RUN_ROLLBACK");
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== "SCANNER_DRY_RUN_ROLLBACK") {
      console.error("[validateTeamRegistration]", message);
      return {
        success: false,
        reason: "SYSTEM_ERROR",
        error: "Validation failed. Please check your input and try again.",
      };
    }
  }

  if (!validationResult) {
    return {
      success: false,
      reason: "SYSTEM_ERROR",
      error: "Validation did not return a result.",
    };
  }

  return validationResult;
}

// Admin: Change Team Leader (migrated from api/admin/event-registrations/change-leader)
// ---------------------------------------------------------------------------

const changeLeaderRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: "action:admin:change-leader",
});

export async function changeTeamLeader(input: {
  teamId: string;
  newLeaderUserId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string }> {
  const { teamId, newLeaderUserId, eventId } = input;

  if (!teamId || !newLeaderUserId || !eventId) {
    return { success: false, error: "Missing required fields." };
  }

  const { allowed, session } = await checkCanManageRegistrations(eventId);
  if (!allowed || !session) {
    return { success: false, error: "Unauthorized." };
  }

  const rl = await changeLeaderRateLimiter.limit(`admin:change-leader:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many attempts. Please try again later." };
  }

  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, name: true, eventId: true, leaderUserId: true, members: { select: { userId: true } } },
  });

  if (!team || team.eventId !== eventId) return { success: false, error: "Team not found." };

  const isMember = team.members.some((m: any) => m.userId === newLeaderUserId);
  if (!isMember) return { success: false, error: "Selected user is not a member of this team." };

  if (team.leaderUserId === newLeaderUserId) {
    return { success: false, error: "This user is already the team leader." };
  }

  const newLeader = await prisma.user.findUnique({
    where: { id: newLeaderUserId },
    select: { id: true, email: true, phone: true },
  });
  if (!newLeader) return { success: false, error: "Selected user not found." };

  await prisma.$transaction([
    prisma.eventRegistration.updateMany({
      where: { teamId, userId: team.leaderUserId ?? "" },
      data: { memberRole: "MEMBER" },
    }),
    prisma.eventRegistration.updateMany({
      where: { teamId, userId: newLeaderUserId },
      data: { memberRole: "LEADER" },
    }),
    prisma.team.update({
      where: { id: teamId },
      data: {
        leaderUserId: newLeaderUserId,
        leaderContactEmailSnapshot: newLeader.email,
        leaderContactPhoneSnapshot: newLeader.phone,
      },
    }),
  ]);

  await logAdminAudit({
    action: "TEAM_LEADER_CHANGED",
    actorId: session.userId,
    actorEmail: session.email || undefined,
    target: teamId,
    status: "SUCCESS",
    details: { eventId, teamName: team.name, previousLeaderId: team.leaderUserId, newLeaderUserId },
  });

  revalidatePath("/admin/event-registrations");
  revalidatePath(`/admin/event-registrations/${eventId}`);

  return { success: true };
}

// ---------------------------------------------------------------------------
// Admin: Delete Team Member (migrated from api/admin/event-registrations/delete-member)
// ---------------------------------------------------------------------------

const deleteMemberRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: "action:admin:delete-member",
});

export async function deleteTeamMember(input: {
  registrationId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string }> {
  const { registrationId, eventId } = input;

  if (!eventId) return { success: false, error: "Event ID is required." };
  if (!registrationId) return { success: false, error: "Registration ID is required." };

  const { allowed, session } = await checkCanManageRegistrations(eventId);
  if (!allowed || !session) {
    return { success: false, error: "Unauthorized." };
  }

  const rl = await deleteMemberRateLimiter.limit(`admin:delete-member:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many attempts. Please try again later." };
  }

  const registration = await prisma.eventRegistration.findUnique({
    where: { id: registrationId },
    select: { id: true, eventId: true, teamId: true, userId: true, memberRole: true },
  });

  if (!registration || registration.eventId !== eventId) {
    return { success: false, error: "Registration not found." };
  }

  await prisma.$transaction(async (tx: any) => {
    await tx.eventRegistration.delete({ where: { id: registration.id } });

    if (!registration.teamId) return;

    const remaining = await tx.eventRegistration.findMany({
      where: { teamId: registration.teamId },
      orderBy: { userId: "asc" },
      select: { userId: true, memberRole: true },
    });

    if (remaining.length === 0) {
      await tx.teamInvite.deleteMany({ where: { teamId: registration.teamId } });
      await tx.team.delete({ where: { id: registration.teamId } });
      return;
    }

    const nextLeader =
      remaining.find((item: any) => item.memberRole === TeamMemberRole.LEADER)?.userId || remaining[0].userId;

    await tx.eventRegistration.updateMany({
      where: { teamId: registration.teamId },
      data: { memberRole: TeamMemberRole.MEMBER },
    });

    await tx.eventRegistration.updateMany({
      where: { teamId: registration.teamId, userId: nextLeader },
      data: { memberRole: TeamMemberRole.LEADER },
    });

    const leaderUser = await tx.user.findUnique({
      where: { id: nextLeader },
      select: { id: true, phone: true, email: true },
    });

    await tx.team.update({
      where: { id: registration.teamId },
      data: {
        memberCount: remaining.length,
        leaderUserId: leaderUser?.id || null,
        leaderContactPhoneSnapshot: leaderUser?.phone || null,
        leaderContactEmailSnapshot: leaderUser?.email || null,
      },
    });
  });

  await logAdminAudit({
    action: "TEAM_MEMBER_DELETED",
    actorId: session.userId,
    actorEmail: session.email || undefined,
    target: registrationId,
    status: "SUCCESS",
    details: { eventId, teamId: registration.teamId, removedUserId: registration.userId },
  });

  revalidatePath("/admin/event-registrations", "layout");
  revalidatePath("/admin/events");
  revalidatePath("/admin/adminDashboard");
  revalidatePath("/userDashboard");
  revalidatePath("/events");
  revalidatePath("/workshops");

  return { success: true };
}

// ---------------------------------------------------------------------------
// Admin: Delete Entire Team (migrated from api/admin/event-registrations/delete-team)
// ---------------------------------------------------------------------------

const deleteTeamRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: "action:admin:delete-team",
});

export async function deleteTeam(input: {
  teamId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string }> {
  const { teamId, eventId } = input;

  if (!eventId) return { success: false, error: "Event ID is required." };
  if (!teamId) return { success: false, error: "Team ID is required." };

  const { allowed, session } = await checkCanManageRegistrations(eventId);
  if (!allowed || !session) {
    return { success: false, error: "Unauthorized." };
  }

  const rl = await deleteTeamRateLimiter.limit(`admin:delete-team:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many attempts. Please try again later." };
  }

  const existingTeam = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, name: true, eventId: true } });
  if (!existingTeam || existingTeam.eventId !== eventId) {
    return { success: false, error: "Team not found." };
  }

  await prisma.$transaction(async (tx: any) => {
    await tx.teamInvite.deleteMany({ where: { teamId } });
    await tx.eventRegistration.deleteMany({ where: { teamId } });
    await tx.team.delete({ where: { id: teamId } });
  });

  await logAdminAudit({
    action: "TEAM_DELETED",
    actorId: session.userId,
    actorEmail: session.email || undefined,
    target: teamId,
    status: "SUCCESS",
    details: { eventId, teamName: existingTeam.name },
  });

  revalidatePath("/admin/event-registrations", "layout");
  revalidatePath("/admin/events");
  revalidatePath("/admin/adminDashboard");
  revalidatePath("/userDashboard");
  revalidatePath("/events");
  revalidatePath("/workshops");

  return { success: true };
}

// ---------------------------------------------------------------------------
// Admin: Lock Entire Team
// ---------------------------------------------------------------------------

const lockTeamRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: "action:admin:lock-team",
});

export async function lockTeamByAdmin(input: {
  teamId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string }> {
  const { teamId, eventId } = input;

  if (!eventId) return { success: false, error: "Event ID is required." };
  if (!teamId) return { success: false, error: "Team ID is required." };

  const { allowed, session } = await checkCanManageRegistrations(eventId);
  if (!allowed || !session) {
    return { success: false, error: "Unauthorized." };
  }

  const rl = await lockTeamRateLimiter.limit(`admin:lock-team:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many attempts. Please try again later." };
  }

  const existingTeam = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, eventId: true },
  });
  if (!existingTeam || existingTeam.eventId !== eventId) {
    return { success: false, error: "Team not found." };
  }

  const { lockTeam } = await import("@/server/services/team-operations.service");

  const result = await lockTeam({
    teamId,
    lockedBy: session.userId,
    db: prisma,
  });

  if (!result.success) {
    return { success: false, error: result.error || "Failed to lock team." };
  }

  await logAdminAudit({
    action: "TEAM_LOCKED_BY_ADMIN",
    actorId: session.userId,
    actorEmail: session.email || undefined,
    target: teamId,
    status: "SUCCESS",
    details: { eventId },
  });

  revalidatePath("/admin/event-registrations", "layout");
  revalidatePath(`/admin/event-registrations/${eventId}`);
  revalidatePath("/admin/events");
  revalidatePath("/admin/adminDashboard");
  revalidatePath("/userDashboard");
  revalidatePath("/events");
  revalidatePath("/workshops");

  return { success: true };
}

// ---------------------------------------------------------------------------
// Admin: Unlock Team (ADMIN only — leaders cannot unlock a locked team)
// ---------------------------------------------------------------------------

const unlockTeamRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: "action:admin:unlock-team",
});

export async function unlockTeamByAdmin(input: {
  teamId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string; joinCode?: string }> {
  const { teamId, eventId } = input;

  if (!eventId) return { success: false, error: "Event ID is required." };
  if (!teamId) return { success: false, error: "Team ID is required." };

  const session = await getSession();
  if (!session || session.role !== Role.ADMIN) {
    return { success: false, error: "Only an admin can unlock a locked team." };
  }

  const rl = await unlockTeamRateLimiter.limit(`admin:unlock-team:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many attempts. Please try again later." };
  }

  const existingTeam = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, name: true, eventId: true, status: true },
  });
  if (!existingTeam || existingTeam.eventId !== eventId) {
    return { success: false, error: "Team not found." };
  }
  if (existingTeam.status !== TeamStatus.LOCKED) {
    return { success: false, error: "Team is not locked." };
  }

  const joinCode = await prisma.$transaction(async (tx) => {
    const newJoinCode = await generateUniqueJoinCode(tx);
    await tx.team.update({
      where: { id: teamId },
      data: {
        status: TeamStatus.OPEN,
        lockedAt: null,
        lockedBy: null,
        joinCode: newJoinCode,
        joinCodeExpiresAt: null,
      },
    });
    return newJoinCode;
  });

  await logAdminAudit({
    action: "TEAM_UNLOCKED_BY_ADMIN",
    actorId: session.userId,
    actorEmail: session.email || undefined,
    status: "SUCCESS",
    details: { teamId, teamName: existingTeam.name, eventId },
  });

  revalidatePath("/admin/event-registrations", "layout");
  revalidatePath(`/admin/event-registrations/${eventId}`);
  revalidatePath("/admin/events");
  revalidatePath("/admin/adminDashboard");
  revalidatePath("/userDashboard");
  revalidatePath("/events");
  revalidatePath("/workshops");

  return { success: true, joinCode };
}

// ---------------------------------------------------------------------------
// Scanner: Read-only participant lookup (ADMIN generic scanner)
// ---------------------------------------------------------------------------

export async function lookupScannerParticipant(input: { qrData: string }): Promise<ScannerScanResponse> {
  const response = await executeSafeAction(
    { permission: Permission.SCAN_ATTENDANCE, roles: [Role.ADMIN] },
    async () => {
      const qrData = input.qrData?.trim();
      if (!qrData) {
        throw new PublicActionError("QR data is required.");
      }

      const activeYear = getActiveYear();
      let decoded: ReturnType<typeof decodeQrPayload>;
      try {
        decoded = decodeQrPayload(qrData);
      } catch (error) {
        throw new PublicActionError(error instanceof Error ? error.message : "Invalid QR code.");
      }

      if (decoded.type !== "USER") {
        throw new PublicActionError("Invalid QR type. Must be a user QR.");
      }
      if (decoded.y !== activeYear) {
        throw new PublicActionError(`QR code is from ${decoded.y}, not the current year (${activeYear}).`);
      }

      const user = await prisma.user.findUnique({
        where: { qrToken: decoded.uid },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          shacklesId: true,
          qrTokenExpiry: true,
          payment: { select: { status: true, year: true } },
        },
      });

      if (!user) throw new PublicActionError("QR token not found or invalid.");
      if (user.qrTokenExpiry && user.qrTokenExpiry.getTime() < Date.now()) {
        throw new PublicActionError("QR token has expired.");
      }
      if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        throw new PublicActionError("Payment not verified for current year.");
      }

      const allEvents = await prisma.event.findMany({
        where: { year: activeYear, isActive: true },
        select: { id: true, name: true, type: true, participationMode: true, teamMinSize: true, teamMaxSize: true },
      });
      const userRegistrations = await prisma.eventRegistration.findMany({
        where: { userId: user.id },
        select: { eventId: true, attended: true },
      });
      const registrationByEventId = new Map(userRegistrations.map((r) => [r.eventId, r]));
      const registeredEvents = allEvents
        .filter((event) => registrationByEventId.has(event.id))
        .map((event) => ({
          id: event.id,
          name: event.name,
          type: event.type,
          attended: registrationByEventId.get(event.id)?.attended ?? false,
        }));
      const availableEvents = allEvents
        .filter((event) => !registrationByEventId.has(event.id))
        .map((event) => ({
          id: event.id,
          name: event.name,
          type: event.type,
          participationMode: event.participationMode,
          minTeamSize: event.teamMinSize,
          maxTeamSize: event.teamMaxSize,
        }));

      return {
        success: true,
        userId: user.id,
        userName: `${user.firstName} ${user.lastName}`.trim(),
        shacklesId: user.shacklesId || undefined,
        registeredEvents,
        availableEvents,
      };
    }
  );

  if (!response.success) {
    return { success: false, error: response.error };
  }
  return response.data;
}

// ---------------------------------------------------------------------------
// Scanner: Process QR Scan (migrated from api/scanner/qr-scan)
// ---------------------------------------------------------------------------

export async function processQRScanAction(input: {
  qrData: string;
  stationId: string;
  eventId?: string;
  operationType: string;
}): Promise<ScannerScanResponse> {
  const { qrData, stationId, eventId, operationType } = input;

  if (!qrData?.trim() || !stationId?.trim() || !operationType) {
    return { success: false, error: "Missing required fields" };
  }

  if (operationType !== "ATTENDANCE" && operationType !== "KIT") {
    return { success: false, error: "Invalid scan operation type." };
  }

  const requiredPermission: Permission =
    operationType === "KIT" ? Permission.SCAN_KIT : Permission.SCAN_ATTENDANCE;

  const response = await executeSafeAction({ permission: requiredPermission }, async (session) => {
    if (operationType === "ATTENDANCE") {
      if (!eventId?.trim()) {
        throw new PublicActionError("An event is required to mark attendance.");
      }
      await assertEventStaffAccess(eventId, Permission.SCAN_ATTENDANCE);
    } else if (eventId?.trim()) {
      await assertEventStaffAccess(eventId, Permission.SCAN_KIT);
    } else {
      await assertKitStationAccess(session);
    }

    return processQRScan(prisma, {
      qrData,
      stationId,
      eventId: eventId?.trim() || undefined,
      operationType,
      actorUserId: session.userId,
      timestamp: new Date(),
    });
  });

  if (!response.success) {
    return { success: false, error: response.error };
  }

  return response.data as ScannerScanResponse;
}

// ---------------------------------------------------------------------------
// Scanner: Check Registration Status (migrated from api/scanner/check-registration)
// ---------------------------------------------------------------------------

export async function checkRegistrationStatus(input: {
  shacklesId?: string;
  qrData?: string;
  eventId: string;
}): Promise<{
  success: boolean;
  error?: string;
  registered?: boolean;
  participant?: { name: string; shacklesId: string | null };
  event?: { id: string; name: string; type: string; participationMode: string; minTeamSize: number | null; maxTeamSize: number | null };
}> {
  const { shacklesId, qrData, eventId } = input;

  if (!eventId || (!shacklesId && !qrData)) {
    return { success: false, error: "Missing qrData/shacklesId or eventId" };
  }

  const { allowed, error } = await checkEventStaff(eventId, Permission.SCAN_ATTENDANCE);
  if (!allowed) {
    return { success: false, error: error || "Forbidden" };
  }

  try {
    let user: {
      id: string;
      firstName: string;
      lastName: string;
      shacklesId: string | null;
      qrTokenExpiry: Date | null;
      payment: { status: string; year: number | null } | null;
    } | null = null;

    const activeYear = getActiveYear();
    if (qrData) {
      let decoded;
      try {
        decoded = decodeQrPayload(qrData);
      } catch (e: any) {
        return { success: false, error: e?.message || "Invalid QR payload" };
      }
      if (decoded.type !== "USER") {
        return { success: false, error: "INVALID ENTITY TYPE" };
      }
      if (decoded.y !== activeYear) {
        return { success: false, error: `QR code is from ${decoded.y}, not ${activeYear}` };
      }
      user = await prisma.user.findUnique({
        where: { qrToken: decoded.uid },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          shacklesId: true,
          qrTokenExpiry: true,
          payment: { select: { status: true, year: true } },
        },
      });
    } else if (shacklesId) {
      const normalizedId = normalizeShacklesId(shacklesId);
      user = await prisma.user.findUnique({
        where: { shacklesId: normalizedId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          shacklesId: true,
          qrTokenExpiry: true,
          payment: { select: { status: true, year: true } },
        },
      });
    }

    if (!user) return { success: false, error: "Participant not found" };
    if (qrData && user.qrTokenExpiry && user.qrTokenExpiry.getTime() < Date.now()) {
      return { success: false, error: "QR code has expired" };
    }
    if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
      return { success: false, error: "Payment not verified for the current year" };
    }

    const registration = await prisma.eventRegistration.findFirst({
      where: { userId: user.id, eventId },
      select: { id: true },
    });

    const event = await prisma.event.findFirst({
      where: { id: eventId, year: getActiveYear(), isActive: true },
      select: { id: true, name: true, type: true, participationMode: true, teamMinSize: true, teamMaxSize: true },
    });

    if (!event) return { success: false, error: "Event not found" };

    return {
      success: true,
      registered: !!registration,
      participant: { name: `${user.firstName} ${user.lastName}`.trim(), shacklesId: user.shacklesId },
      event: {
        id: event.id,
        name: event.name,
        type: event.type || "OTHER",
        participationMode: event.participationMode,
        minTeamSize: event.teamMinSize,
        maxTeamSize: event.teamMaxSize,
      },
    };
  } catch (error) {
    console.error("Check Registration Error:", error);
    return { success: false, error: "Internal Server Error" };
  }
}

// ---------------------------------------------------------------------------
// Scanner: Shared schedule-overlap & rate-limit helpers
// ---------------------------------------------------------------------------

const scannerRegRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: "action:scanner:reg",
});

function normalizeScannerSlot(date: Date, endDate?: Date | null) {
  const start = date;
  let end = endDate ?? date;
  if (end < start) end = start;
  if (end.getTime() === start.getTime()) end = new Date(end.getTime() + 1);
  return { start, end };
}

function slotsOverlap(a: { start: Date; end: Date }, b: { start: Date; end: Date }) {
  return a.start < b.end && b.start < a.end;
}

async function hasScannerTimeConflict(
  tx: Prisma.TransactionClient,
  userId: string,
  event: { id: string; date: Date | null; endDate: Date | null; isAllDay: boolean },
  activeYear: number
): Promise<string | null> {
  if (!event.date || event.isAllDay) return null;
  const currentSlot = normalizeScannerSlot(event.date, event.endDate);
  const existingRegs = await tx.eventRegistration.findMany({
    where: {
      userId,
      eventId: { not: event.id },
      event: {
        year: activeYear,
        isAllDay: false,
        date: { not: null },
      },
    },
    select: {
      event: {
        select: { name: true, date: true, endDate: true },
      },
    },
  });

  const conflict = existingRegs.find((reg) => {
    if (!reg.event.date) return false;
    return slotsOverlap(currentSlot, normalizeScannerSlot(reg.event.date, reg.event.endDate));
  });
  return conflict?.event.name ?? null;
}

// ---------------------------------------------------------------------------
// Scanner: Register for Event (migrated from api/scanner/register-for-event)
// ---------------------------------------------------------------------------

export async function scannerRegisterForEvent(input: {
  shacklesId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string; registrationId?: string; message?: string }> {
  const { shacklesId, eventId } = input;

  if (!shacklesId?.trim() || !eventId?.trim()) {
    return { success: false, error: "Missing shacklesId or eventId" };
  }

  const activeYear = getActiveYear();
  const { allowed, error, session } = await checkEventStaff(eventId, Permission.ONSPOT_INDIVIDUAL_REG);
  if (!allowed || !session) {
    return { success: false, error: error || "Forbidden" };
  }

  const rl = await scannerRegRateLimiter.limit(`scanner:ind:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many registration requests. Please slow down." };
  }

  const normalizedId = normalizeShacklesId(shacklesId);

  try {
    const result = await runSerializableTransaction(prisma, async (tx) => {
      const event = await tx.event.findFirst({
        where: { id: eventId, year: activeYear, isActive: true },
        select: {
          id: true,
          name: true,
          category: true,
          participationMode: true,
          date: true,
          endDate: true,
          isAllDay: true,
          maxParticipants: true,
        },
      });
      if (!event) return { error: "Event not found" as const };
      if (event.participationMode === "TEAM") {
        return { error: "Use team registration for team events." as const };
      }

      await tx.$executeRaw`SELECT id FROM "Event" WHERE id = ${event.id} FOR UPDATE`;

      const user = await tx.user.findUnique({
        where: { shacklesId: normalizedId },
        select: {
          id: true,
          payment: { select: { status: true, year: true, packageType: true } },
        },
      });
      if (!user) return { error: "Participant not found" as const };
      if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        return { error: "Participant payment is not verified for the current year." as const };
      }
      if (user.payment.packageType && !canAccessEventCategory(user.payment.packageType, event.category)) {
        return { error: "Participant's registration pass does not cover this event category." as const };
      }

      const existingRegistration = await tx.eventRegistration.findUnique({
        where: { userId_eventId: { userId: user.id, eventId: event.id } },
        select: { id: true },
      });
      if (existingRegistration) {
        return { error: "Participant already registered for this event" as const };
      }

      const conflictName = await hasScannerTimeConflict(tx, user.id, event, activeYear);
      if (conflictName) {
        return { error: `Participant is already registered for ${conflictName} in this time slot.` as const };
      }

      const currentParticipants = await tx.eventRegistration.count({ where: { eventId: event.id } });
      if (event.maxParticipants != null && currentParticipants + 1 > event.maxParticipants) {
        return { error: "This event is full." as const };
      }

      const registration = await tx.eventRegistration.create({
        data: {
          userId: user.id,
          eventId: event.id,
          year: activeYear,
          attended: false,
          source: "ON_SPOT",
          syncStatus: "APPLIED",
        },
        select: { id: true },
      });

      return { registrationId: registration.id, eventName: event.name, participantId: user.id };
    });

    if ("error" in result) {
      return { success: false, error: result.error };
    }

    await logAdminAudit({
      action: "SCANNER_INDIVIDUAL_REGISTER",
      actorId: session.userId,
      actorEmail: session.email || undefined,
      target: result.participantId,
      status: "SUCCESS",
      details: { eventId, eventName: result.eventName, shacklesId: normalizedId },
    });

    return {
      success: true,
      registrationId: result.registrationId,
      message: "Participant registered for event. Scan again to mark attendance.",
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { success: false, error: "Participant already registered for this event" };
    }
    console.error("Register for Event Error:", error);
    return { success: false, error: "Internal Server Error" };
  }
}

// ---------------------------------------------------------------------------
// Scanner: Create Team (migrated from api/scanner/create-team)
// ---------------------------------------------------------------------------

export async function scannerCreateTeam(input: {
  scannedShacklesId: string;
  memberShacklesIds: string[];
  eventId: string;
  teamName: string;
  lockStatus?: string;
}): Promise<{ success: boolean; error?: string; teamId?: string; totalMembers?: number; message?: string }> {
  const { scannedShacklesId, memberShacklesIds, eventId, teamName, lockStatus } = input;

  if (!scannedShacklesId?.trim() || !memberShacklesIds || !eventId?.trim() || !teamName?.trim()) {
    return { success: false, error: "Missing required fields" };
  }

  if (!Array.isArray(memberShacklesIds)) {
    return { success: false, error: "memberShacklesIds must be an array" };
  }

  if (lockStatus !== undefined && lockStatus !== "LOCKED" && lockStatus !== "OPEN") {
    return { success: false, error: "Invalid lock status." };
  }

  const trimmedTeamName = teamName.trim();
  const normalizedName = normalizeTeamName(trimmedTeamName);
  const nameCheck = validateTeamName(trimmedTeamName, normalizedName);
  if (!nameCheck.isValid) {
    return { success: false, error: nameCheck.error || "Invalid team name." };
  }

  const activeYear = getActiveYear();
  const { allowed, error, session } = await checkEventStaff(eventId, Permission.ONSPOT_TEAM_REG);
  if (!allowed || !session) {
    return { success: false, error: error || "Forbidden" };
  }

  const rl = await scannerRegRateLimiter.limit(`scanner:team:${session.userId}`);
  if (!rl.success) {
    return { success: false, error: "Too many registration requests. Please slow down." };
  }

  const normalizedCaptainId = normalizeShacklesId(scannedShacklesId);
  const normalizedMemberIds = memberShacklesIds.map((id) => normalizeShacklesId(id)).filter(Boolean);

  if (normalizedMemberIds.includes(normalizedCaptainId)) {
    return { success: false, error: "Captain cannot be in team members list" };
  }
  if (new Set(normalizedMemberIds).size !== normalizedMemberIds.length) {
    return { success: false, error: "Duplicate members in team" };
  }

  try {
    const result = await runSerializableTransaction(prisma, async (tx) => {
      const event = await tx.event.findFirst({
        where: { id: eventId, year: activeYear, isActive: true },
        select: {
          id: true,
          name: true,
          category: true,
          participationMode: true,
          date: true,
          endDate: true,
          isAllDay: true,
          teamMinSize: true,
          teamMaxSize: true,
          maxTeams: true,
          maxParticipants: true,
        },
      });
      if (!event) return { error: "Event not found" as const };
      if (event.participationMode !== "TEAM") {
        return { error: "This event is not a team event" as const };
      }

      await tx.$executeRaw`SELECT id FROM "Event" WHERE id = ${event.id} FOR UPDATE`;

      const captain = await tx.user.findUnique({
        where: { shacklesId: normalizedCaptainId },
        select: {
          id: true,
          email: true,
          phone: true,
          shacklesId: true,
          payment: { select: { status: true, year: true, packageType: true } },
        },
      });
      if (!captain) return { error: "Captain (scanned user) not found" as const };

      const members = normalizedMemberIds.length
        ? await tx.user.findMany({
            where: { shacklesId: { in: normalizedMemberIds } },
            select: {
              id: true,
              shacklesId: true,
              payment: { select: { status: true, year: true, packageType: true } },
            },
          })
        : [];

      if (members.length !== normalizedMemberIds.length) {
        const foundIds = new Set(members.map((m) => m.shacklesId));
        const missingIds = normalizedMemberIds.filter((id) => !foundIds.has(id));
        return { error: `Members not found: ${missingIds.join(", ")}` as const };
      }

      const allParticipants = [captain, ...members];
      const totalSize = allParticipants.length;
      if (event.teamMinSize && totalSize < event.teamMinSize) {
        return { error: `Team size ${totalSize} is below minimum ${event.teamMinSize}` as const };
      }
      if (event.teamMaxSize && totalSize > event.teamMaxSize) {
        return { error: `Team size ${totalSize} exceeds maximum ${event.teamMaxSize}` as const };
      }

      for (const participant of allParticipants) {
        if (participant.payment?.status !== "VERIFIED" || participant.payment?.year !== activeYear) {
          return {
            error: `Payment is not verified for ${participant.shacklesId || "participant"} for the current year.`,
          };
        }
        if (participant.payment.packageType && !canAccessEventCategory(participant.payment.packageType, event.category)) {
          return {
            error: `${participant.shacklesId || "Participant"}'s pass does not cover this event category.`,
          };
        }
        const conflictName = await hasScannerTimeConflict(tx, participant.id, event, activeYear);
        if (conflictName) {
          return {
            error: `${participant.shacklesId || "Participant"} is already registered for ${conflictName} in this time slot.`,
          };
        }
      }

      const allTeamUserIds = allParticipants.map((p) => p.id);
      const existingRegs = await tx.eventRegistration.findMany({
        where: { eventId: event.id, userId: { in: allTeamUserIds } },
        select: { userId: true },
      });
      if (existingRegs.length > 0) {
        return { error: "One or more team members are already registered for this event." as const };
      }

      const existingTeamName = await tx.team.findUnique({
        where: { eventId_nameNormalized: { eventId: event.id, nameNormalized: normalizedName } },
        select: { id: true },
      });
      if (existingTeamName) {
        return { error: "A team with this name already exists." as const };
      }

      const currentTeams = await tx.team.count({ where: { eventId: event.id } });
      if (event.maxTeams != null && currentTeams + 1 > event.maxTeams) {
        return { error: "Team slots for this event are full." as const };
      }

      const currentParticipants = await tx.eventRegistration.count({ where: { eventId: event.id } });
      if (event.maxParticipants != null && currentParticipants + totalSize > event.maxParticipants) {
        return { error: "Not enough participant slots remaining in this event." as const };
      }

      const isLocked = lockStatus === "LOCKED" || (event.teamMaxSize != null && totalSize === event.teamMaxSize);
      const finalStatus = isLocked ? TeamStatus.LOCKED : TeamStatus.OPEN;
      const teamCode = await generateUniqueTeamCode(tx, event.id);
      const joinCode = isLocked ? null : await generateUniqueJoinCode(tx);

      const team = await tx.team.create({
        data: {
          eventId: event.id,
          name: trimmedTeamName,
          nameNormalized: normalizedName,
          teamCode,
          joinCode,
          status: finalStatus,
          leaderUserId: captain.id,
          leaderContactEmailSnapshot: captain.email,
          leaderContactPhoneSnapshot: captain.phone,
          memberCount: totalSize,
          lockedAt: isLocked ? new Date() : null,
          lockedBy: isLocked ? session.userId : null,
        },
      });

      await tx.eventRegistration.createMany({
        data: allTeamUserIds.map((userId) => ({
          userId,
          eventId: event.id,
          teamId: team.id,
          year: activeYear,
          attended: false,
          memberRole: userId === captain.id ? TeamMemberRole.LEADER : TeamMemberRole.MEMBER,
          teamName: trimmedTeamName,
          teamSize: totalSize,
          source: "ON_SPOT",
          syncStatus: "APPLIED",
        })),
      });

      return {
        teamId: team.id,
        eventName: event.name,
        totalMembers: totalSize,
        isLocked,
      };
    });

    if ("error" in result) {
      return { success: false, error: result.error };
    }

    await logAdminAudit({
      action: "SCANNER_TEAM_CREATE",
      actorId: session.userId,
      actorEmail: session.email || undefined,
      target: result.teamId,
      status: "SUCCESS",
      details: {
        eventId,
        eventName: result.eventName,
        teamName: trimmedTeamName,
        totalMembers: result.totalMembers,
        locked: result.isLocked,
      },
    });

    return {
      success: true,
      teamId: result.teamId,
      totalMembers: result.totalMembers,
      message: result.isLocked
        ? "Team created and locked successfully."
        : `Draft team "${trimmedTeamName}" saved successfully.`,
    };
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = String((error.meta as { target?: unknown } | undefined)?.target ?? "");
      if (target.includes("nameNormalized")) {
        return { success: false, error: "A team with this name already exists." };
      }
      return { success: false, error: "One or more team members are already registered for this event." };
    }
    console.error("Create Team Error:", error);
    return { success: false, error: "Internal Server Error" };
  }
}
