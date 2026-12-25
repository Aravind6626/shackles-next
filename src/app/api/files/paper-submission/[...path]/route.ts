import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/**
 * GET /api/files/paper-submission/[...path]
 * Serves paper submission files with team-member or event-assigned staff authorization.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: rawSegments } = await params;

    const session = await getSession();
    if (!session?.userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    // Tolerate legacy doubled `paper-submissions/` prefix.
    const segments =
      rawSegments?.[0] === "paper-submissions" ? rawSegments.slice(1) : rawSegments;

    if (!segments || segments.length !== 3) {
      return NextResponse.json({ error: "Invalid file path." }, { status: 400 });
    }

    const hasTraversal = segments.some(
      (seg) => !seg || seg === ".." || seg === "." || seg.includes("/") || seg.includes("\\")
    );
    if (hasTraversal) {
      return NextResponse.json({ error: "Invalid file path." }, { status: 400 });
    }

    const relativePath = segments.join("/");
    const localRef = `/api/files/paper-submission/${relativePath}`;
    const r2Ref = `paper-submissions/${relativePath}`;

    const submission = await prisma.paperSubmission.findFirst({
      where: {
        OR: [
          { abstractUrl: { in: [localRef, r2Ref] } },
          { presentationUrl: { in: [localRef, r2Ref] } },
        ],
      },
      select: { eventId: true, teamId: true },
    });

    if (!submission) {
      return NextResponse.json({ error: "File not found." }, { status: 404 });
    }

    const { eventId, teamId } = submission;

    const userRole = session.role;
    if (userRole === "ADMIN") {
      // Allowed
    } else if (userRole === "COORDINATOR") {
      // Must be assigned as coordinator for this specific event (matches paper-submission.ts).
      const assignment = await prisma.eventStaffAssignment.findFirst({
        where: {
          eventId,
          userId: session.userId,
          staffRole: "COORDINATOR",
        },
        select: { id: true },
      });
      if (!assignment) {
        return NextResponse.json({ error: "Unauthorized access to this event's file." }, { status: 403 });
      }
    } else if (userRole === "VOLUNTEER") {
      return NextResponse.json({ error: "Insufficient permissions to access submission files." }, { status: 403 });
    } else {
      const registration = await prisma.eventRegistration.findUnique({
        where: {
          userId_eventId: {
            userId: session.userId,
            eventId,
          },
        },
        select: { teamId: true },
      });
      if (!registration || registration.teamId !== teamId) {
        return NextResponse.json({ error: "Unauthorized access to this file." }, { status: 403 });
      }
    }

    const storageRoot = path.resolve(process.cwd(), "storage", "uploads", "paper-submissions");
    const resolved = path.resolve(storageRoot, ...segments);

    if (!resolved.startsWith(storageRoot + path.sep)) {
      return NextResponse.json({ error: "Invalid file path." }, { status: 400 });
    }

    const fileBuffer = await fs.readFile(resolved);
    const ext = path.extname(resolved).replace(".", "").toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": "attachment",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "File not found." }, { status: 404 });
  }
}
