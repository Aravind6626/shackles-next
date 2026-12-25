import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { getStorageProvider, shouldUseR2, shouldUseLocal } from "@/lib/storage-provider";
import { deleteFromR2, uploadToR2 } from "@/lib/r2";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { createRateLimiter, getClientIdentifier } from "@/lib/rate-limit";
import { getActiveYear } from "@/lib/edition";
import { buildPaperSubmissionPath } from "@/lib/paper-submission-path";
import {
  MULTIPART_OVERHEAD_BYTES,
  exceedsContentLength,
  payloadTooLargeResponse,
} from "@/lib/request-guards";

const MAX_PAPER_UPLOAD_BYTES = 30 * 1024 * 1024; // 30 MB

const paperUploadRateLimiter = createRateLimiter({
  maxRequests: 5,
  windowMs: 60 * 1000,
  keyPrefix: "api:upload:paper-submission",
});

const ALLOWED_EXTENSIONS = ["pdf", "doc", "docx", "ppt", "pptx"] as const;
type AllowedExt = (typeof ALLOWED_EXTENSIONS)[number];

const MIME_TYPES: Record<AllowedExt, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

async function deleteStoredPaperSubmissionFileBestEffort(reference: string) {
  try {
    const localPrefix = "/api/files/paper-submission/";
    if (reference.startsWith(localPrefix)) {
      const relative = reference.slice(localPrefix.length);
      const segments = relative.split("/");
      if (
        !relative ||
        segments.some(
          (segment) => !segment || segment === "." || segment === ".." || segment.includes("\\")
        )
      ) {
        return;
      }
      const root = path.resolve(process.cwd(), "storage", "uploads", "paper-submissions");
      const target = path.resolve(root, ...segments);
      if (!target.startsWith(root + path.sep)) return;
      await fs.unlink(target);
      return;
    }

    if (reference.startsWith("paper-submissions/")) {
      await deleteFromR2(reference);
    }
  } catch {
    // Best-effort cleanup only; never fail the upload response for cleanup.
  }
}

function detectExtensionFromFilename(fileName: string): AllowedExt | null {
  const ext = fileName.toLowerCase().split(".").pop() || "";
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(ext) ? (ext as AllowedExt) : null;
}

function matchesDocumentMagicBytes(buffer: Buffer, ext: AllowedExt): boolean {
  if (buffer.length < 8) return false;
  if (ext === "pdf") {
    return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (ext === "doc" || ext === "ppt") {
    // OLE2 Compound File Binary Format: D0 CF 11 E0 A1 B1 1A E1
    return (
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0 &&
      buffer[4] === 0xa1 &&
      buffer[5] === 0xb1 &&
      buffer[6] === 0x1a &&
      buffer[7] === 0xe1
    );
  }
  // docx / pptx are ZIP archives: PK\x03\x04
  return buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session?.userId) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const identifier = getClientIdentifier(request);
    const [ipLimit, userLimit] = await Promise.all([
      paperUploadRateLimiter.limit(`ip:${identifier}`),
      paperUploadRateLimiter.limit(`user:${session.userId}`),
    ]);
    if (!ipLimit.success || !userLimit.success) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }

    if (exceedsContentLength(request, MAX_PAPER_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES)) {
      return payloadTooLargeResponse("Uploaded document is too large (max 30MB).");
    }

    const formData = await request.formData();
    const file = formData.get("file");
    const type = formData.get("type");
    const teamId = formData.get("teamId");
    const eventId = formData.get("eventId");

    if (!(file instanceof File) || !type || !teamId || !eventId) {
      return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
    }

    const fileType = String(type);
    const strTeamId = String(teamId).trim();
    const strEventId = String(eventId).trim();

    if (fileType !== "abstract" && fileType !== "presentation") {
      return NextResponse.json({ error: "Invalid type. Must be 'abstract' or 'presentation'." }, { status: 400 });
    }

    const maxLimit = fileType === "abstract" ? 10 * 1024 * 1024 : MAX_PAPER_UPLOAD_BYTES;
    if (file.size === 0 || file.size > maxLimit) {
      return NextResponse.json(
        { error: `File size must be between 1 byte and ${fileType === "abstract" ? "10MB" : "30MB"}.` },
        { status: 400 }
      );
    }

    const extension = detectExtensionFromFilename(file.name || "");
    if (!extension) {
      return NextResponse.json(
        { error: "Invalid file type. Only PDF, DOC, DOCX, PPT, and PPTX files are allowed." },
        { status: 400 }
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    if (!matchesDocumentMagicBytes(bytes, extension)) {
      return NextResponse.json(
        { error: "File content does not match the declared document format." },
        { status: 400 }
      );
    }

    const team = await prisma.team.findUnique({
      where: { id: strTeamId },
      include: {
        event: true,
        paperSubmission: true,
      },
    });

    if (!team) {
      return NextResponse.json({ error: "Team not found." }, { status: 404 });
    }

    if (team.eventId !== strEventId || !team.event.requiresDocumentSubmission) {
      return NextResponse.json({ error: "Invalid event or event doesn't require document submission." }, { status: 400 });
    }

    if (team.leaderUserId !== session.userId) {
      return NextResponse.json({ error: "Only the team leader is authorized to upload files." }, { status: 403 });
    }

    const activeYear = getActiveYear();
    const leaderPayment = await prisma.payment.findUnique({
      where: { userId: session.userId },
      select: { status: true, year: true },
    });
    if (leaderPayment?.status !== "VERIFIED" || leaderPayment?.year !== activeYear) {
      return NextResponse.json(
        { error: "A verified payment for the current year is required to upload documents." },
        { status: 403 }
      );
    }

    const now = new Date();
    if (fileType === "abstract") {
      const abstractDeadline = team.paperSubmission?.abstractDeadline || team.event.submissionDeadline;
      if (abstractDeadline && now > new Date(abstractDeadline)) {
        return NextResponse.json({ error: "Submission deadline has passed for abstracts." }, { status: 400 });
      }
    } else {
      if (team.paperSubmission?.selectionStatus !== "SELECTED") {
        return NextResponse.json({ error: "Your team must be SELECTED to upload the presentation." }, { status: 400 });
      }
      const presentationDeadline = team.paperSubmission?.presentationDeadline;
      if (presentationDeadline && now > new Date(presentationDeadline)) {
        return NextResponse.json({ error: "Submission deadline has passed for presentations." }, { status: 400 });
      }
    }

    const filename = `${fileType}_${randomUUID()}.${extension}`;
    const { eventSlug, teamSlug, relativeWithinBucket, storagePath } =
      buildPaperSubmissionPath({
        eventName: team.event.name,
        eventId: strEventId,
        teamName: team.name,
        teamId: strTeamId,
        filename,
      });
    const storageProvider = getStorageProvider();

    let storedReference = "";
    if (shouldUseLocal(storageProvider)) {
      const storageRoot = path.resolve(process.cwd(), "storage", "uploads", "paper-submissions");
      const fileDir = path.resolve(storageRoot, eventSlug, teamSlug);
      const filePath = path.resolve(fileDir, filename);

      if (!filePath.startsWith(storageRoot + path.sep)) {
        return NextResponse.json({ error: "Invalid file path." }, { status: 400 });
      }

      await fs.mkdir(fileDir, { recursive: true });
      await fs.writeFile(filePath, bytes);
      storedReference = `/api/files/paper-submission/${relativeWithinBucket}`;
    } else if (shouldUseR2(storageProvider)) {
      await uploadToR2({
        key: storagePath,
        body: bytes,
        contentType: MIME_TYPES[extension],
        upsert: true,
      });
      storedReference = storagePath;
    } else {
      return NextResponse.json({ error: "Unsupported storage provider configuration." }, { status: 500 });
    }

    const previousReference =
      fileType === "abstract"
        ? team.paperSubmission?.abstractUrl ?? null
        : team.paperSubmission?.presentationUrl ?? null;

    try {
      if (fileType === "abstract") {
        await prisma.paperSubmission.upsert({
          where: { teamId: strTeamId },
          update: {
            abstractUrl: storedReference,
            abstractSubmittedAt: new Date(),
          },
          create: {
            teamId: strTeamId,
            eventId: strEventId,
            abstractUrl: storedReference,
            abstractSubmittedAt: new Date(),
          },
        });
      } else {
        await prisma.paperSubmission.update({
          where: { teamId: strTeamId },
          data: {
            presentationUrl: storedReference,
            presentationSubmittedAt: new Date(),
          },
        });
      }
    } catch (dbError) {
      await deleteStoredPaperSubmissionFileBestEffort(storedReference);
      throw dbError;
    }

    if (previousReference && previousReference !== storedReference) {
      await deleteStoredPaperSubmissionFileBestEffort(previousReference);
    }

    revalidatePath("/userDashboard");
    revalidatePath(`/admin/paper-submissions/${strEventId}`);

    return NextResponse.json({
      success: true,
      url: storedReference,
    });
  } catch (error) {
    console.error("[paper-submission upload] Unhandled error:", error);
    return NextResponse.json({ error: "Failed to upload document. Please try again." }, { status: 500 });
  }
}
