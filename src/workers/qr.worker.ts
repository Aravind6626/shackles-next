import { Worker, Job } from "bullmq";
import { valkeyConnection } from "@/lib/valkey";
import { QUEUE_NAMES, QRJobData } from "@/lib/queues/registry";
import { prisma } from "@/lib/prisma";
import QRCode from "qrcode";
import { getStorageProvider, shouldUseDigitalOcean, shouldUseLocal } from "@/lib/storage-provider";
import { uploadToSpaces } from "@/lib/digitalocean/spaces";
import { encodeQrPayload } from "@/server/services/qr.service";
import { safeLogInfo, safeLogError } from "@/lib/safe-log";
import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";

async function processQRGeneration(job: Job<QRJobData>) {
  const { userId, shacklesId, qrToken, registrationType, year } = job.data;

  try {
    // 1. Generate QR Value
    const qrValue = encodeQrPayload({
      v: 1,
      type: 'USER',
      uid: qrToken,
      sid: shacklesId,
      y: year,
    });

    // 2. Generate Buffer
    const qrBuffer = await QRCode.toBuffer(qrValue, {
      width: 400,
      margin: 2,
      errorCorrectionLevel: 'H',
    });

    // 3. Storage
    const month = String(new Date().getUTCMonth() + 1).padStart(2, "0");
    const typeSegment = registrationType.toLowerCase();
    
    // Add 16 characters of random entropy to prevent predictable URLs (IDOR vulnerability)
    const entropy = crypto.randomBytes(8).toString("hex");
    const fileName = `${shacklesId}-${entropy}.png`;
    
    const spacesKey = `qr-codes/${year}/${month}/${typeSegment}/${fileName}`;

    const storageProvider = getStorageProvider();
    let qrPath: string;

    if (shouldUseLocal(storageProvider)) {
      const storageDir = path.join(process.cwd(), "storage", "qr-codes");
      const fileDir = path.join(storageDir, year.toString(), month, typeSegment);
      const filePath = path.join(fileDir, fileName);
      
      await fs.mkdir(fileDir, { recursive: true });
      await fs.writeFile(filePath, qrBuffer);
      qrPath = `qr-codes/${year}/${month}/${typeSegment}/${fileName}`;
    } else {
      await uploadToSpaces({
        key: spacesKey,
        body: qrBuffer,
        contentType: "image/png",
        upsert: true,
        acl: "public-read",
      });
      qrPath = spacesKey;
    }

    // 4. Update Database
    await prisma.user.update({
      where: { id: userId },
      data: {
        qrPath,
        updatedAt: new Date(),
      },
    });

    // 5. Send Payment Verified Email (with QR code as public URL)
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          email: true,
          firstName: true,
          lastName: true,
          shacklesId: true,
          payment: { select: { packageType: true } },
        },
      });

      if (user?.email && user.shacklesId) {
        // Always generate a public CDN URL for the email
        const cdnBase = process.env.DO_SPACES_CDN_BASE_URL || "https://shackles-dev.sgp1.cdn.digitaloceanspaces.com";
        const qrImageUrl = `${cdnBase.replace(/\/$/, "")}/${qrPath}`;


        const { sendPaymentVerificationEmail } = await import("@/server/services/email.service");
        await sendPaymentVerificationEmail({
          userEmail: user.email,
          userName: `${user.firstName} ${user.lastName}`.trim(),
          shacklesId: user.shacklesId,
          packageType: user.payment?.packageType || "EVENT_ONLY",
          eventYear: year,
          qrImageUrl,
        });
        safeLogInfo('[QRWorker]', `Payment verification email sent to ${user.email}`);
      }
    } catch (emailError) {
      // Non-fatal: QR was generated successfully, just log the email failure
      safeLogError(`[QRWorker] Failed to send verification email for ${userId}`, emailError);
    }

    return { success: true, qrPath };
  } catch (error) {
    safeLogError(`[QRWorker] Failed to process job ${job.id}`, error);
    throw error;
  }
}

export const qrWorker = new Worker(
  QUEUE_NAMES.QR_GENERATION,
  processQRGeneration,
  {
    connection: valkeyConnection,
    concurrency: 5,
  }
);

qrWorker.on("completed", (job) => {
  safeLogInfo('[QRWorker]', `Job ${job.id} completed successfully`);
});

qrWorker.on("failed", (job, err) => {
  safeLogError(`[QRWorker] Job ${job?.id} failed`, err);
});
