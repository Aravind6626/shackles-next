import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type AdminAuditRecord = {
  timestamp: string;
  action: string;
  actorId: string;
  actorEmail?: string | null;
  target?: string;
  status?: "SUCCESS" | "FAILED";
  details?: Record<string, unknown>;
};

type FilterOptions = {
  action?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  q?: string;
  limit?: number;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDayStart(isoDate: string): Date | null {
  if (!ISO_DATE_RE.test(isoDate)) return null;
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseDayEnd(isoDate: string): Date | null {
  if (!ISO_DATE_RE.test(isoDate)) return null;
  const parsed = new Date(`${isoDate}T23:59:59.999Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function readAdminAuditLogs(options: FilterOptions = {}) {
  const actionFilter = options.action?.trim().toUpperCase();
  const statusFilter = options.status?.trim().toUpperCase();
  const dateFrom = options.dateFrom?.trim() ? parseDayStart(options.dateFrom.trim()) : null;
  const dateTo = options.dateTo?.trim() ? parseDayEnd(options.dateTo.trim()) : null;
  const query = options.q?.trim().toLowerCase();
  const limit = Math.min(options.limit && options.limit > 0 ? options.limit : 500, 2000);

  const where: Prisma.AdminAuditLogWhereInput = {};
  if (actionFilter) where.action = { equals: actionFilter, mode: "insensitive" };
  if (statusFilter) where.status = { equals: statusFilter, mode: "insensitive" };
  if (dateFrom || dateTo) {
    where.createdAt = {
      ...(dateFrom ? { gte: dateFrom } : {}),
      ...(dateTo ? { lte: dateTo } : {}),
    };
  }

  try {
    const rows = await prisma.adminAuditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query ? Math.min(limit * 4, 2000) : limit,
    });

    const records: AdminAuditRecord[] = rows.map((row) => ({
      timestamp: row.createdAt.toISOString(),
      action: row.action,
      actorId: row.actorId,
      actorEmail: row.actorEmail,
      target: row.target ?? undefined,
      status: row.status === "FAILED" ? "FAILED" : row.status === "SUCCESS" ? "SUCCESS" : undefined,
      details:
        row.details && typeof row.details === "object" && !Array.isArray(row.details)
          ? (row.details as Record<string, unknown>)
          : undefined,
    }));

    if (!query) return records;

    return records
      .filter((record) => {
        const haystack =
          `${record.action} ${record.status || ""} ${record.actorEmail || ""} ${record.actorId} ${record.target || ""} ${JSON.stringify(record.details || {})}`.toLowerCase();
        return haystack.includes(query);
      })
      .slice(0, limit);
  } catch (error) {
    console.error("[admin-audit] database read failed", error);
    return [] as AdminAuditRecord[];
  }
}
