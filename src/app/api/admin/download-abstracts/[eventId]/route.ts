import { NextRequest, NextResponse } from "next/server";
import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { assertAdminOrCoordinator } from "@/server/actions/paper-submission";
import { prisma } from "@/lib/prisma";
import { createRateLimiter, getClientIdentifier } from "@/lib/rate-limit";
import { getSpacesClient, getSpacesConfig } from "@/lib/digitalocean/spaces";

export const dynamic = "force-dynamic";

const downloadAbstractsRateLimiter = createRateLimiter({
  maxRequests: 2,
  windowMs: 60_000,
  keyPrefix: "api:admin:download-abstracts",
});

function getAllowedStorageHosts(): Set<string> {
  const hosts = new Set<string>();
  const candidates = [
    process.env.DO_SPACES_ENDPOINT,
    process.env.DO_SPACES_CDN_BASE_URL,
    process.env.NEXT_PUBLIC_APP_URL,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      hosts.add(new URL(raw).hostname.toLowerCase());
    } catch {
      // Ignore malformed env values
    }
  }
  return hosts;
}

function isTrustedHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith(".digitaloceanspaces.com")) return true;
    return getAllowedStorageHosts().has(host);
  } catch {
    return false;
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string }> }
) {
  try {
    const { eventId } = await params;

    const auth = await assertAdminOrCoordinator(eventId);
    if (auth.error) {
      return new NextResponse(auth.error, { status: 403 });
    }

    const rateKey = auth.session?.userId || getClientIdentifier(req);
    const { success } = await downloadAbstractsRateLimiter.limit(rateKey);
    if (!success) {
      return new NextResponse("Too many requests. Please try again later.", { status: 429 });
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { name: true },
    });

    if (!event) {
      return new NextResponse("Event not found", { status: 404 });
    }

    const submissions = await prisma.paperSubmission.findMany({
      where: {
        eventId,
        abstractUrl: { not: null },
      },
      include: {
        team: {
          select: {
            name: true,
            teamCode: true,
          },
        },
      },
    });

    if (submissions.length === 0) {
      return new NextResponse("No abstracts found for this event.", { status: 404 });
    }

    const archive = new ZipArchive({ zlib: { level: 5 } });
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();

    let streamFailed = false;
    let writeChain = Promise.resolve();

    archive.on("data", (chunk: Buffer) => {
      if (streamFailed) return;
      writeChain = writeChain
        .then(() => writer.write(chunk))
        .catch(() => {
          streamFailed = true;
          archive.abort();
        });
    });

    archive.on("end", () => {
      writeChain.finally(() => {
        if (!streamFailed) {
          writer.close().catch(() => {});
        }
      });
    });

    archive.on("error", (err) => {
      console.error("Archiver error:", err);
      streamFailed = true;
      writer.abort(err).catch(() => {});
    });

    (async () => {
      for (const sub of submissions) {
        if (streamFailed || !sub.abstractUrl) continue;

        try {
          let nodeStream: Readable | null = null;
          let ext = "pdf";

          if (sub.abstractUrl.startsWith("http://") || sub.abstractUrl.startsWith("https://")) {
            if (!isTrustedHttpUrl(sub.abstractUrl)) {
              console.warn(`[download-abstracts] Skipped untrusted URL for team ${sub.team.teamCode}`);
              continue;
            }
            const response = await fetch(sub.abstractUrl);
            if (!response.ok || !response.body) continue;
            const urlObj = new URL(sub.abstractUrl);
            ext = urlObj.pathname.split(".").pop() || "pdf";
            // @ts-expect-error - Readable.fromWeb type mismatch with fetch body
            nodeStream = Readable.fromWeb(response.body);
          } else if (sub.abstractUrl.startsWith("/api/")) {
            const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
            const fullUrl = new URL(sub.abstractUrl, appUrl).toString();
            const response = await fetch(fullUrl, {
              headers: {
                cookie: req.headers.get("cookie") || "",
              },
            });
            if (!response.ok || !response.body) continue;
            ext = sub.abstractUrl.split(".").pop() || "pdf";
            // @ts-expect-error - Readable.fromWeb type mismatch with fetch body
            nodeStream = Readable.fromWeb(response.body);
          } else {
            const client = getSpacesClient();
            const config = getSpacesConfig();
            const command = new GetObjectCommand({
              Bucket: config.bucket,
              Key: sub.abstractUrl,
            });
            const response = await client.send(command);
            if (!response.Body) continue;
            ext = sub.abstractUrl.split(".").pop() || "pdf";
            nodeStream = response.Body as Readable;
          }

          if (!nodeStream) continue;

          const safeTeamName = sub.team.name.replace(/[^a-zA-Z0-9]/g, "_").substring(0, 30);
          const safeExt = ext.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) || "pdf";
          archive.append(nodeStream, {
            name: `${safeTeamName}_${sub.team.teamCode}_Abstract.${safeExt}`,
          });
        } catch (err) {
          console.error(`Error processing abstract for ${sub.team.teamCode}:`, err);
        }
      }

      archive.finalize();
    })();

    const safeEventName = event.name.replace(/[^a-zA-Z0-9]/g, "_");
    return new NextResponse(readable, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="Abstracts_${safeEventName}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Bulk download error:", error);
    return new NextResponse("Internal Server Error", { status: 500 });
  }
}
