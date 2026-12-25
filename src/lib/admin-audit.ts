import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

type AuditEntry = {
  action: string;
  actorId: string;
  actorEmail?: string | null;
  target?: string;
  status?: "SUCCESS" | "FAILED";
  details?: Record<string, unknown>;
};

export async function logAdminAudit(entry: AuditEntry) {
  const payload = {
    type: "admin_audit",
    timestamp: new Date().toISOString(),
    ...entry,
  };

  // Emit structured JSON to stdout so platform log drains retain audit logs.
  console.info(JSON.stringify(payload));

  try {
    await prisma.adminAuditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actorId,
        actorEmail: entry.actorEmail ?? null,
        target: entry.target ?? null,
        status: entry.status ?? "SUCCESS",
        details: (entry.details ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (error) {
    console.error("[admin-audit] database write failed", error);
  }
}
