import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * GET /api/files/payment-proof/[...path]
 * Serves payment proof images from private storage with ownership / ADMIN authorization.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: rawSegments } = await params;

  const session = await getSession();
  if (!session?.userId) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  if (!rawSegments || rawSegments.length === 0) {
    return NextResponse.json({ error: "File path required" }, { status: 400 });
  }

  // Tolerate legacy doubled `payment-proofs/` prefix if present in older DB rows.
  const segments =
    rawSegments[0] === "payment-proofs" ? rawSegments.slice(1) : rawSegments;

  if (segments.length === 0) {
    return NextResponse.json({ error: "File path required" }, { status: 400 });
  }

  const hasTraversal = segments.some(
    (seg) => !seg || seg === ".." || seg === "." || seg.includes("/") || seg.includes("\\")
  );
  if (hasTraversal) {
    return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
  }

  const relativePath = segments.join("/");
  const canonicalKey = `payment-proofs/${relativePath}`;

  // Authorization: ADMIN or the payment owner only.
  if (session.role !== "ADMIN") {
    const payment = await prisma.payment.findFirst({
      where: {
        OR: [
          { proofPath: canonicalKey },
          { proofPath: relativePath },
          { proofUrl: { endsWith: `/api/files/payment-proof/${relativePath}` } },
          { proofUrl: { endsWith: `/api/files/payment-proof/${canonicalKey}` } },
        ],
      },
      select: { userId: true },
    });

    if (!payment || payment.userId !== session.userId) {
      return NextResponse.json({ error: "Unauthorized access to this file." }, { status: 403 });
    }
  }

  const storageRoot = path.resolve(process.cwd(), "storage", "uploads", "payment-proofs");
  const resolved = path.resolve(storageRoot, ...segments);

  if (!resolved.startsWith(storageRoot + path.sep)) {
    return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
  }

  try {
    const fileBuffer = await fs.readFile(resolved);
    const ext = path.extname(resolved).replace(".", "").toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    return new NextResponse(fileBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}
