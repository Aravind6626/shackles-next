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
  generateUniqueJoinCode,
  generateUniqueTeamCode,
} from "@/server/services/team-registration.service";
import { decodeQrPayload } from "@/server/services/qr.service";
import { processQRScan } from "@/server/services/qr-management.service";
import { executeSafeAction } from "@/lib/safe-action";
import { Permission } from "@/lib/permissions";
import { Role, TeamMemberRole, TeamStatus } from "@prisma/client";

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
    throw new Error("Event not found for the active year.");
  }
  const access = await checkEventStaff(event.id, permission);
  if (!access.allowed) {
    throw new Error(access.error || "Not authorized for this event.");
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
    throw new Error(eventId ? "Event not found for the active year." : "No active kit distribution station found.");
  }

  const access = await checkEventStaff(event.id, Permission.SCAN_KIT);
  if (!access.allowed) {
    throw new Error(access.error || "Not authorized for kit distribution.");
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
      throw new Error("Invalid QR type. Must be a user QR.");
    }
    if (decoded.y !== activeYear) {
      throw new Error(`QR code is from ${decoded.y}, not the active year (${activeYear}).`);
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
      throw new Error("Invalid QR Code");
    }
    if (user.qrTokenExpiry && user.qrTokenExpiry.getTime() < Date.now()) {
      throw new Error("QR Code has expired");
    }
    if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
      throw new Error("Payment not verified for the current year");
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
      if (!user) throw new Error("Participant not found.");
      if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        throw new Error("Only payment-verified participants can receive a kit.");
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
        throw new Error("Kit has already been issued to this participant.");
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
    select: { id: true, eventId: true, leaderUserId: true, members: { select: { userId: true } } },
  });

  if (!team || team.eventId !== eventId) return { success: false, error: "Team not found." };

  const isMember = team.members.some((m: any) => m.userId === newLeaderUserId);
  if (!isMember) return { success: false, error: "Selected user is not a member of this team." };

  if (team.leaderUserId === newLeaderUserId) {
    return { success: false, error: "This user is already the team leader." };
  }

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
      data: { leaderUserId: newLeaderUserId },
    }),
  ]);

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

  const existingTeam = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, eventId: true } });
  if (!existingTeam || existingTeam.eventId !== eventId) {
    return { success: false, error: "Team not found." };
  }

  await prisma.$transaction(async (tx: any) => {
    await tx.eventRegistration.deleteMany({ where: { teamId } });
    await tx.team.delete({ where: { id: teamId } });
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
        throw new Error("QR data is required.");
      }

      const activeYear = getActiveYear();
      let decoded: ReturnType<typeof decodeQrPayload>;
      try {
        decoded = decodeQrPayload(qrData);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : "Invalid QR code.");
      }

      if (decoded.type !== "USER") {
        throw new Error("Invalid QR type. Must be a user QR.");
      }
      if (decoded.y !== activeYear) {
        throw new Error(`QR code is from ${decoded.y}, not the current year (${activeYear}).`);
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

      if (!user) throw new Error("QR token not found or invalid.");
      if (user.qrTokenExpiry && user.qrTokenExpiry.getTime() < Date.now()) {
        throw new Error("QR token has expired.");
      }
      if (user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        throw new Error("Payment not verified for current year.");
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
        throw new Error("An event is required to mark attendance.");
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
    let user: { id: string; firstName: string; lastName: string; shacklesId: string | null } | null = null;

    if (qrData) {
      const activeYear = getActiveYear();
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
        select: { id: true, firstName: true, lastName: true, shacklesId: true },
      });
    } else if (shacklesId) {
      const normalizedId = normalizeShacklesId(shacklesId);
      user = await prisma.user.findUnique({
        where: { shacklesId: normalizedId },
        select: { id: true, firstName: true, lastName: true, shacklesId: true },
      });
    }

    if (!user) return { success: false, error: "Participant not found" };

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
// Scanner: Register for Event (migrated from api/scanner/register-for-event)
// ---------------------------------------------------------------------------

export async function scannerRegisterForEvent(input: {
  shacklesId: string;
  eventId: string;
}): Promise<{ success: boolean; error?: string; registrationId?: string; message?: string }> {
  const { shacklesId, eventId } = input;

  if (!shacklesId || !eventId) {
    return { success: false, error: "Missing shacklesId or eventId" };
  }

  const activeYear = getActiveYear();
  const event = await prisma.event.findFirst({
    where: { id: eventId, year: activeYear, isActive: true },
    select: { id: true },
  });
  if (!event) {
    return { success: false, error: "Event not found" };
  }

  const { allowed, error } = await checkEventStaff(event.id, Permission.ONSPOT_INDIVIDUAL_REG);
  if (!allowed) {
    return { success: false, error: error || "Forbidden" };
  }

  try {
    const user = await prisma.user.findUnique({
      where: { shacklesId },
      select: { id: true },
    });

    if (!user) return { success: false, error: "Participant not found" };

    const existingRegistration = await prisma.eventRegistration.findFirst({
      where: { userId: user.id, eventId: event.id },
      select: { id: true },
    });

    if (existingRegistration) {
      return { success: false, error: "Participant already registered for this event" };
    }

    const registration = await prisma.eventRegistration.create({
      data: { userId: user.id, eventId, year: activeYear, attended: false },
      select: { id: true },
    });

    return { success: true, registrationId: registration.id, message: "Participant registered for event. Scan again to mark attendance." };
  } catch (error) {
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

  if (!scannedShacklesId || !memberShacklesIds || !eventId || !teamName) {
    return { success: false, error: "Missing required fields" };
  }

  if (!Array.isArray(memberShacklesIds)) {
    return { success: false, error: "memberShacklesIds must be an array" };
  }

  const activeYear = getActiveYear();
  const event = await prisma.event.findFirst({
    where: { id: eventId, year: activeYear, isActive: true },
    select: { id: true, type: true, participationMode: true, teamMinSize: true, teamMaxSize: true },
  });

  if (!event) return { success: false, error: "Event not found" };

  const { allowed, error } = await checkEventStaff(event.id, Permission.ONSPOT_TEAM_REG);
  if (!allowed) {
    return { success: false, error: error || "Forbidden" };
  }

  try {
    if (event.participationMode !== "TEAM") {
      return { success: false, error: "This event is not a team event" };
    }

    const normalizedCaptainId = normalizeShacklesId(scannedShacklesId);
    const captain = await prisma.user.findUnique({
      where: { shacklesId: normalizedCaptainId },
      select: { id: true, email: true, phone: true },
    });

    if (!captain) return { success: false, error: "Captain (scanned user) not found" };

    const normalizedMemberIds = memberShacklesIds.map(id => normalizeShacklesId(id));
    const members = await prisma.user.findMany({
      where: { shacklesId: { in: normalizedMemberIds } },
      select: { id: true, shacklesId: true },
    });

    if (members.length !== normalizedMemberIds.length) {
      const foundIds = new Set(members.map((m: any) => m.shacklesId));
      const missingIds = normalizedMemberIds.filter((id) => !foundIds.has(id));
      return { success: false, error: `Members not found: ${missingIds.join(", ")}` };
    }

    const totalSize = 1 + normalizedMemberIds.length;
    if (event.teamMinSize && totalSize < event.teamMinSize) {
      return { success: false, error: `Team size ${totalSize} is below minimum ${event.teamMinSize}` };
    }
    if (event.teamMaxSize && totalSize > event.teamMaxSize) {
      return { success: false, error: `Team size ${totalSize} exceeds maximum ${event.teamMaxSize}` };
    }

    const memberIds = members.map((m: any) => m.id);
    if (memberIds.includes(captain.id)) {
      return { success: false, error: "Captain cannot be in team members list" };
    }
    if (new Set(memberIds).size !== memberIds.length) {
      return { success: false, error: "Duplicate members in team" };
    }

    const existingRegs = await prisma.eventRegistration.findMany({
      where: { eventId, userId: { in: [captain.id, ...memberIds] } },
      select: { userId: true, teamId: true },
    });

    for (const reg of existingRegs) {
      if (reg.teamId) {
        return { success: false, error: "One or more team members already in a team for this event" };
      }
    }

    const normalizedName = normalizeTeamName(teamName);
    const session = await getSession();
    const isLocked = lockStatus === "LOCKED";
    const isFull = totalSize === event.teamMaxSize;
    const finalStatus = (isLocked || isFull) ? "LOCKED" : "OPEN";

    const result = await prisma.$transaction(async (tx: any) => {
      const existingTeamName = await tx.team.findUnique({
        where: { eventId_nameNormalized: { eventId, nameNormalized: normalizedName } },
      });

      if (existingTeamName) {
        throw new Error("A_TEAM_WITH_THIS_NAME_ALREADY_EXISTS");
      }

      const teamCode = await generateUniqueTeamCode(tx, eventId);

      const team = await tx.team.create({
        data: {
          eventId,
          name: teamName,
          nameNormalized: normalizedName,
          teamCode,
          status: finalStatus,
          leaderUserId: captain.id,
          leaderContactEmailSnapshot: captain.email,
          leaderContactPhoneSnapshot: captain.phone,
          memberCount: totalSize,
          lockedAt: (isLocked || isFull) ? new Date() : null,
          lockedBy: (isLocked || isFull) ? String(session?.userId || "") : null,
        },
      });

      const allTeamUserIds = [captain.id, ...memberIds];
      await tx.eventRegistration.createMany({
        data: allTeamUserIds.map((userId) => ({
          userId,
          eventId,
          teamId: team.id,
          year: activeYear,
          attended: false,
          memberRole: userId === captain.id ? "LEADER" : "MEMBER",
          teamName: teamName,
          teamSize: totalSize,
          source: "ONLINE" as const,
          syncStatus: "APPLIED" as const,
        })),
      });

      return {
        success: true,
        teamId: team.id,
        totalMembers: totalSize,
        message: isLocked ? "Team created and locked successfully." : `Draft team "${teamName}" saved successfully.`,
      };
    });

    return result;
  } catch (error: any) {
    if (error.code === "P2002") {
      return { success: false, error: "A team with this name already exists" };
    }
    if (error.message === "A_TEAM_WITH_THIS_NAME_ALREADY_EXISTS") {
      return { success: false, error: "A team with this name already exists" };
    }
    console.error("Create Team Error:", error);
    return { success: false, error: "Internal Server Error" };
  }
}
