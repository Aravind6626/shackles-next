import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import type { Prisma } from "@prisma/client";
import { createRateLimiter } from "@/lib/rate-limit";
import { stringifyCsvRow } from "@/lib/csv";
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

    const currentUser = await prisma.user.findUnique({
      where: { id: session.userId as string },
      select: { id: true, email: true, role: true },
    });

    if (!currentUser || currentUser.role !== "ADMIN") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const rateLimitResult = await adminAccommodationDownloadRateLimiter.limit(
      `admin:accommodations:download:${currentUser.id}`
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

    const where: Prisma.AccommodationWhereInput = { user: { gender } };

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
      actorId: currentUser.id,
      actorEmail: currentUser.email,
      target: gender,
      status: "SUCCESS",
      details: { rows: accommodations.length, filename },
    });

    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[accommodations download]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
