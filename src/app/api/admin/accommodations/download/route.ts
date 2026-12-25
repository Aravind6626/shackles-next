import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import type { Prisma } from "@prisma/client";
import { createRateLimiter } from "@/lib/rate-limit";
import { stringifyCsvRow } from "@/lib/csv";
import { getActiveYear } from "@/lib/edition";
import { logAdminAudit } from "@/lib/admin-audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const adminAccommodationDownloadRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: "api:admin:accommodations:download",
});

export async function GET(request: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (session.role !== "ADMIN") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const rateLimitResult = await adminAccommodationDownloadRateLimiter.limit(
      `admin:accommodations:download:${session.userId}`
    );
    if (!rateLimitResult.success) {
      const retryAfterSeconds = Math.max(1, Math.ceil((rateLimitResult.reset - Date.now()) / 1000));
      return NextResponse.json(
        { error: "Too many accommodation download requests. Please try again later." },
        {
          status: 429,
          headers: {
            "x-ratelimit-limit": "10",
            "x-ratelimit-remaining": String(rateLimitResult.remaining),
            "x-ratelimit-reset": String(rateLimitResult.reset),
            "retry-after": String(retryAfterSeconds),
          },
        }
      );
    }

    const gender = request.nextUrl.searchParams.get("gender");
    if (!gender || !["MALE", "FEMALE"].includes(gender)) {
      return NextResponse.json({ error: "Invalid gender parameter" }, { status: 400 });
    }

    const activeYear = getActiveYear();
    const where: Prisma.AccommodationWhereInput = {
      user: {
        gender,
        payment: { status: "VERIFIED", year: activeYear },
      },
    };

    const accommodations = await prisma.accommodation.findMany({
      where,
      include: {
        user: {
          select: {
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
            collegeName: true,
            gender: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const lines = [
      stringifyCsvRow(["Name", "Phone", "Email", "College", "Gender", "Dates on Stay"]),
      ...accommodations.map((acc) =>
        stringifyCsvRow([
          `${acc.user.firstName} ${acc.user.lastName}`,
          acc.user.phone,
          acc.user.email,
          acc.user.collegeName,
          acc.user.gender || "UNKNOWN",
          acc.days.join("; "),
        ])
      ),
    ];

    const csvContent = lines.join("\n");
    const timestamp = new Date().toISOString().split("T")[0];
    const filename = `accommodations-${gender.toLowerCase()}-${timestamp}.csv`;

    await logAdminAudit({
      action: "ACCOMMODATIONS_EXPORT",
      actorId: session.userId,
      actorEmail: session.email,
      target: gender,
      status: "SUCCESS",
      details: { year: activeYear, rows: accommodations.length, filename },
    });

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[accommodations download]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
