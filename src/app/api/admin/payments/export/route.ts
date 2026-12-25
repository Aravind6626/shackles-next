import { PaymentStatus } from "@prisma/client";
import { stringifyCsvRow } from "@/lib/csv";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { createRateLimiter } from "@/lib/rate-limit";
import { getActiveYear } from "@/lib/edition";
import { logAdminAudit } from "@/lib/admin-audit";

const adminPaymentsExportRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: "api:admin:payments:export",
});

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function parseStatus(raw: string | null): PaymentStatus | null {
  const value = (raw || "VERIFIED").toUpperCase();
  if (value === "PENDING") return "PENDING";
  if (value === "VERIFIED") return "VERIFIED";
  if (value === "REJECTED") return "REJECTED";
  if (value === "ALL") return null;
  return "VERIFIED";
}

export async function GET(request: Request) {
  const session = await getSession();
  if (!session?.userId || session.role !== "ADMIN") {
    return new Response("Unauthorized", { status: 401 });
  }

  const adminUserId = String(session.userId);
  const rateLimitResult = await adminPaymentsExportRateLimiter.limit(`admin:payments:export:${adminUserId}`);
  if (!rateLimitResult.success) {
    const retryAfterSeconds = Math.max(1, Math.ceil((rateLimitResult.reset - Date.now()) / 1000));
    return Response.json(
      { error: "Too many payment export requests. Please try again later." },
      {
        status: 429,
        headers: {
          "x-ratelimit-limit": "20",
          "x-ratelimit-remaining": String(rateLimitResult.remaining),
          "x-ratelimit-reset": String(rateLimitResult.reset),
          "retry-after": String(retryAfterSeconds),
        },
      }
    );
  }

  const { searchParams } = new URL(request.url);
  const status = parseStatus(searchParams.get("status"));
  const activeYear = getActiveYear();

  const payments = await prisma.payment.findMany({
    where: {
      ...(status ? { status } : {}),
      year: activeYear,
    },
    include: { user: true },
    orderBy: { createdAt: "desc" },
  });

  const lines = [
    stringifyCsvRow([
      "name",
      "phone",
      "email",
      "college",
      "department",
      "year",
      "amount",
      "transactionId",
      "status",
      "registeredAt",
      "verifiedAt",
      "verifiedBy",
      "rejectedAt",
      "shacklesId",
    ]),
    ...payments.map((payment) =>
      stringifyCsvRow([
        `${payment.user.firstName} ${payment.user.lastName}`,
        payment.user.phone,
        payment.user.email,
        payment.user.collegeName,
        payment.user.department,
        payment.user.yearOfStudy,
        payment.amount,
        payment.transactionId,
        payment.status,
        payment.createdAt.toISOString(),
        payment.verifiedAt?.toISOString() || "",
        payment.verifiedBy || "",
        payment.rejectedAt?.toISOString() || "",
        payment.user.shacklesId || "",
      ])
    ),
  ];

  const statusSegment = status || "ALL";
  const fileName = `payment-verifications-${String(statusSegment).toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;

  await logAdminAudit({
    action: "PAYMENTS_EXPORT",
    actorId: adminUserId,
    actorEmail: session.email || undefined,
    target: String(statusSegment),
    status: "SUCCESS",
    details: { year: activeYear, rows: payments.length, fileName },
  });

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(`${fileName}`)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
