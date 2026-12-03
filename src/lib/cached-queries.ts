import { revalidatePath, revalidateTag, unstable_cache } from 'next/cache';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';

export type PublicEventType = 'TECHNICAL' | 'NON-TECHNICAL' | 'SPECIAL';

const PUBLIC_EVENT_SELECT = {
  id: true,
  name: true,
  description: true,
  rulesUrl: true,
  date: true,
  endDate: true,
  participationMode: true,
  teamMinSize: true,
  teamMaxSize: true,
  trainerName: true,
  coordinatorName: true,
  coordinatorPhone: true,
  contactName: true,
  contactPhone: true,
} satisfies Prisma.EventSelect;

function serializePublicEvents(
  events: Array<Prisma.EventGetPayload<{ select: typeof PUBLIC_EVENT_SELECT }>>
) {
  return events.map((event) => ({
    ...event,
    date: event.date?.toISOString() ?? null,
    endDate: event.endDate?.toISOString() ?? null,
  }));
}

/**
 * Cached public events query per active year and type (TECHNICAL, NON-TECHNICAL, SPECIAL).
 * Accepts uncategorized rows (category: null) so legacy/CSV records remain visible.
 */
export const getCachedPublicEventsByType = unstable_cache(
  async (year: number, eventType: PublicEventType) => {
    const events = await prisma.event.findMany({
      where: {
        year,
        type: eventType,
        OR: [{ category: 'EVENT' }, { category: null }],
        isActive: true,
        isTemplate: false,
        isArchived: false,
        ...(eventType === 'SPECIAL' ? { name: { not: 'KIT DISTRIBUTION' } } : {}),
      },
      orderBy: [{ date: 'asc' }, { name: 'asc' }],
      select: PUBLIC_EVENT_SELECT,
    });

    return serializePublicEvents(events);
  },
  ['public-events-by-type'],
  { revalidate: 3600, tags: ['events'] }
);

/**
 * Cached public workshops query per active year.
 * Excludes template rows and supports rows tagged via category=WORKSHOP or legacy type=WORKSHOP.
 */
export const getCachedPublicWorkshops = unstable_cache(
  async (year: number) => {
    const workshops = await prisma.event.findMany({
      where: {
        year,
        OR: [{ category: 'WORKSHOP' }, { category: null, type: 'WORKSHOP' }],
        isActive: true,
        isTemplate: false,
        isArchived: false,
      },
      orderBy: [{ date: 'asc' }, { name: 'asc' }],
      select: PUBLIC_EVENT_SELECT,
    });

    return serializePublicEvents(workshops);
  },
  ['public-workshops'],
  { revalidate: 3600, tags: ['events'] }
);

/**
 * Revalidates all public event/workshop pages and immediately expires the shared events cache tag.
 */
export function revalidatePublicEvents() {
  revalidateTag('events', { expire: 0 });
  revalidatePath('/admin/events');
  revalidatePath('/events');
  revalidatePath('/events/technical');
  revalidatePath('/events/non-technical');
  revalidatePath('/events/special');
  revalidatePath('/workshops');
}

/**
 * Cached dashboard statistics — revalidates every 30 seconds.
 * This prevents 11+ concurrent Prisma queries on every admin dashboard page load.
 */
export const getCachedDashboardStats = unstable_cache(
  async () => {
    const [
      totalRegistrations,
      verifiedPayments,
      pendingPayments,
      generalOnly,
      workshopOnly,
      bothTypes,
      kitsIssued,
      totalAccommodations,
      maleAccommodations,
      femaleAccommodations,
      events,
    ] = await Promise.all([
      prisma.user.count({ where: { payment: { status: 'VERIFIED' } } }),
      prisma.payment.count({ where: { status: 'VERIFIED' } }),
      prisma.payment.count({ where: { status: 'PENDING' } }),
      prisma.user.count({ 
        where: { 
          registrationType: 'GENERAL',
          payment: { status: 'VERIFIED' }
        } 
      }),
      prisma.user.count({ 
        where: { 
          registrationType: 'WORKSHOP',
          payment: { status: 'VERIFIED' }
        } 
      }),
      prisma.user.count({ 
        where: { 
          registrationType: 'COMBO',
          payment: { status: 'VERIFIED' }
        } 
      }),
      prisma.user.count({ where: { kitStatus: 'ISSUED' } }),
      prisma.accommodation.count(),
      prisma.accommodation.count({ where: { user: { gender: 'MALE' } } }),
      prisma.accommodation.count({ where: { user: { gender: 'FEMALE' } } }),
      prisma.event
        .findMany({
          orderBy: { name: 'asc' },
          include: {
            registrations: {
              where: {
                user: {
                  payment: {
                    status: 'VERIFIED'
                  }
                }
              },
              select: { teamSize: true },
            },
          },
        })
        .catch(() => []),
    ]);

    return {
      totalRegistrations,
      verifiedPayments,
      pendingPayments,
      generalOnly,
      workshopOnly,
      bothTypes,
      kitsIssued,
      totalAccommodations,
      maleAccommodations,
      femaleAccommodations,
      events,
    };
  },
  ['dashboard-stats'],
  { revalidate: 30 }
);

/**
 * Cached on-spot summary — revalidates every 15 seconds.
 */
export const getCachedOnSpotSummary = unstable_cache(
  async () => {
    const [total, pending, verified, rejected, cash, online] = await Promise.all([
      prisma.user.count({ where: { onSpotProfile: { isNot: null } } }),
      prisma.payment.count({
        where: { user: { onSpotProfile: { isNot: null } }, status: 'PENDING' },
      }),
      prisma.payment.count({
        where: { user: { onSpotProfile: { isNot: null } }, status: 'VERIFIED' },
      }),
      prisma.payment.count({
        where: { user: { onSpotProfile: { isNot: null } }, status: 'REJECTED' },
      }),
      prisma.payment.count({
        where: {
          user: { onSpotProfile: { isNot: null } },
          paymentChannel: 'CASH',
        },
      }),
      prisma.payment.count({
        where: {
          user: { onSpotProfile: { isNot: null } },
          paymentChannel: 'ONLINE',
        },
      }),
    ]);

    return { total, pending, verified, rejected, cash, online };
  },
  ['onspot-summary'],
  { revalidate: 15 }
);
