import crypto from "crypto";
import { promises as fs } from "fs";
import path from "path";
import QRCode from "qrcode";
import { prisma } from "@/lib/prisma";
import { getStorageProvider, shouldUseLocal } from "@/lib/storage-provider";
import { uploadToSpaces, resolveSpacesPublicUrlFromCdn } from "@/lib/digitalocean/spaces";
import { encodeQrPayload } from "@/server/services/qr.service";
import { safeLogInfo, safeLogError } from "@/lib/safe-log";

export interface GenerateQrInput {
  userId: string;
  shacklesId: string;
  qrToken: string;
  registrationType: string;
  year: number;
}

/**
 * Generates a participant QR code PNG inline (no queue worker needed at ~300 participants),
 * persists it to local storage or DigitalOcean Spaces, updates user.qrPath, and sends
 * the payment verification email (non-fatal on email failure).
 */
export async function generateAndDeliverParticipantQr(input: GenerateQrInput) {
  const { userId, shacklesId, qrToken, registrationType, year } = input;

  const qrValue = encodeQrPayload({
    v: 1,
    type: "USER",
    uid: qrToken,
    sid: shacklesId,
    y: year,
  });

  const qrBuffer = await QRCode.toBuffer(qrValue, {
    width: 400,
    margin: 2,
    errorCorrectionLevel: "H",
  });

  const month = String(new Date().getUTCMonth() + 1).padStart(2, "0");
  const typeSegment = registrationType.toLowerCase();
  // Add 16 hex chars of entropy to prevent predictable QR file URLs.
  const entropy = crypto.randomBytes(8).toString("hex");
  const fileName = `${shacklesId}-${entropy}.png`;
  const relativeKey = `qr-codes/${year}/${month}/${typeSegment}/${fileName}`;

  const storageProvider = getStorageProvider();
  let qrImageUrl: string | undefined;

  if (shouldUseLocal(storageProvider)) {
    const fileDir = path.join(process.cwd(), "storage", "qr-codes", String(year), month, typeSegment);
    await fs.mkdir(fileDir, { recursive: true });
    await fs.writeFile(path.join(fileDir, fileName), qrBuffer);
  } else {
    await uploadToSpaces({
      key: relativeKey,
      body: qrBuffer,
      contentType: "image/png",
      upsert: true,
      acl: "public-read",
    });
    qrImageUrl = resolveSpacesPublicUrlFromCdn(relativeKey) ?? undefined;
  }

  await prisma.user.update({
    where: { id: userId },
    data: {
      qrPath: relativeKey,
      updatedAt: new Date(),
    },
  });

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
      const { sendPaymentVerificationEmail } = await import("@/server/services/email.service");
      await sendPaymentVerificationEmail({
        userEmail: user.email,
        userName: `${user.firstName} ${user.lastName}`.trim(),
        shacklesId: user.shacklesId,
        packageType: user.payment?.packageType || "EVENT_ONLY",
        eventYear: year,
        qrImageUrl,
      });
      safeLogInfo("[QR]", `Payment verification email sent to ${user.email}`);
    }
  } catch (emailError) {
    safeLogError(`[QR] Failed to send verification email for ${userId}`, emailError);
  }

  return { success: true, qrPath: relativeKey };
}
