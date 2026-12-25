import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getEventParticipantCount } from "@/server/services/capacity.service";

export const publicEventSelect = {
  id: true,
  name: true,
  year: true,
  type: true,
  category: true,
  dayLabel: true,
  date: true,
  endDate: true,
  isAllDay: true,
  isActive: true,
  description: true,
  rulesUrl: true,
  teamMinSize: true,
  teamMaxSize: true,
  maxTeams: true,
  maxParticipants: true,
} satisfies Prisma.EventSelect;

export type PublicEventRecord = Prisma.EventGetPayload<{
  select: typeof publicEventSelect;
}>;

export async function getPublicEventsForYear(
  year: number
): Promise<PublicEventRecord[]> {
  return prisma.event.findMany({
    where: { year },
    select: publicEventSelect,
    orderBy: [{ date: "asc" }, { name: "asc" }],
  });
}

export async function getEventAvailabilityCounts(
  eventId: string
): Promise<{ participantCount: number; teamCount: number }> {
  const [participantCount, teamCount] = await Promise.all([
    getEventParticipantCount({ db: prisma, eventId }),
    prisma.team.count({
      where: { eventId, status: { not: "CANCELLED" } },
    }),
  ]);
  return { participantCount, teamCount };
}
