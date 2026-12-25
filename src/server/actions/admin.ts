'use server'

import crypto from "crypto";
import { PaymentCaptureSource, Prisma, Role } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getActiveYear } from "@/lib/edition";
import { resolvePassConfig } from "@/lib/pricing";
import { allocateShacklesId } from "@/server/services/shackles-id.service";
import { runSerializableTransaction } from "@/server/services/transaction.service";
import { executeSafeAction, PublicActionError } from "@/lib/safe-action";
import { logAdminAudit } from "@/lib/admin-audit";
import { generateAndDeliverParticipantQr } from "@/server/services/qr-image.service";

export type VerifyPaymentMetadata = {
  expectedCaptureSource?: PaymentCaptureSource;
  deviceId?: string;
  note?: string;
  reason?: string;
};

export async function verifyUserPayment(
  userId: string,
  action: "APPROVE" | "REJECT",
  metadata?: VerifyPaymentMetadata
) {
  return executeSafeAction({ roles: [Role.ADMIN] }, async (session) => {
    const activeYear = getActiveYear();

    if (action === "REJECT") {
      await runSerializableTransaction(prisma, async (tx) => {
        const payment = await tx.payment.findUnique({
          where: { userId },
          select: { status: true, captureSource: true },
        });
        if (!payment) {
          throw new PublicActionError("Payment record not found.");
        }
        if (
          metadata?.expectedCaptureSource &&
          payment.captureSource !== metadata.expectedCaptureSource
        ) {
          throw new PublicActionError("Payment record source mismatch.");
        }
        if (payment.status !== "PENDING") {
          throw new PublicActionError(`Payment is already ${payment.status} and cannot be rejected.`);
        }

        await tx.payment.update({
          where: { userId },
          data: {
            status: "REJECTED",
            rejectedAt: new Date(),
            verifiedBy: session.userId,
            rejectionReason: metadata?.reason || null,
            verificationNote: metadata?.note || null,
          },
        });
      });

      await logAdminAudit({
        action: "PAYMENT_REJECTED",
        actorId: session.userId,
        actorEmail: session.email || undefined,
        target: userId,
        status: "SUCCESS",
        details: {
          year: activeYear,
          captureSource: metadata?.expectedCaptureSource ?? null,
          reason: metadata?.reason ?? null,
        },
      });
    } else {
      const maxRetries = 5;
      let qrUploadContext: {
        userId: string;
        shacklesId: string;
        qrToken: string;
        registrationType: string;
      } | null = null;

      for (let attempt = 0; attempt < maxRetries && !qrUploadContext; attempt += 1) {
        const qrToken = crypto.randomBytes(32).toString("hex");
        const qrTokenExpiry = new Date();
        qrTokenExpiry.setDate(qrTokenExpiry.getDate() + 30);

        try {
          qrUploadContext = await runSerializableTransaction(prisma, async (tx) => {
            const user = await tx.user.findUnique({
              where: { id: userId },
              select: {
                id: true,
                registrationType: true,
                onSpotProfile: { select: { id: true } },
                payment: {
                  select: {
                    status: true,
                    captureSource: true,
                    packageType: true,
                  },
                },
              },
            });

            if (!user || !user.payment) {
              throw new PublicActionError("User or payment record not found.");
            }
            if (
              metadata?.expectedCaptureSource &&
              user.payment.captureSource !== metadata.expectedCaptureSource
            ) {
              throw new PublicActionError("Payment record source mismatch.");
            }
            if (user.payment.status !== "PENDING") {
              throw new PublicActionError(`Payment is already ${user.payment.status}.`);
            }

            const isOnSpot =
              user.payment.captureSource === "ON_SPOT" || Boolean(user.onSpotProfile);

            const shacklesId = await allocateShacklesId({
              tx,
              year: activeYear,
              registrationType: user.registrationType,
              channel: isOnSpot ? "ON_SPOT" : "ONLINE",
              startFrom: isOnSpot ? 500 : 1,
            });

            const pass = resolvePassConfig(user.registrationType);

            await tx.payment.update({
              where: { userId },
              data: {
                status: "VERIFIED",
                verifiedAt: new Date(),
                verifiedBy: session.userId,
                year: activeYear,
                packageType: user.payment.packageType ?? pass.packageType,
                verificationDeviceId: metadata?.deviceId || null,
                verificationNote: metadata?.note || null,
              },
            });

            await tx.user.update({
              where: { id: userId },
              data: {
                role: "PARTICIPANT",
                shacklesId,
                qrToken,
                qrImageUrl: null,
                qrPath: null,
                qrTokenExpiry,
                // Privilege change invalidates any pre-existing session tokens.
                sessionVersion: { increment: 1 },
              },
            });

            return {
              userId,
              shacklesId,
              qrToken,
              registrationType: user.registrationType,
            };
          });
        } catch (error) {
          const prismaError = error as Prisma.PrismaClientKnownRequestError;
          const isUniqueConflict = prismaError?.code === "P2002";
          if (!isUniqueConflict || attempt === maxRetries - 1) {
            throw error;
          }
        }
      }

      if (!qrUploadContext) {
        throw new PublicActionError("Could not allocate a unique Shackles ID for this year.");
      }

      await logAdminAudit({
        action: "PAYMENT_APPROVED",
        actorId: session.userId,
        actorEmail: session.email || undefined,
        target: userId,
        status: "SUCCESS",
        details: {
          year: activeYear,
          shacklesId: qrUploadContext.shacklesId,
          registrationType: qrUploadContext.registrationType,
          captureSource: metadata?.expectedCaptureSource ?? null,
        },
      });

      try {
        await generateAndDeliverParticipantQr({
          userId: qrUploadContext.userId,
          shacklesId: qrUploadContext.shacklesId,
          qrToken: qrUploadContext.qrToken,
          registrationType: qrUploadContext.registrationType,
          year: activeYear,
        });
      } catch (qrError) {
        console.error("Failed to generate participant QR image:", qrError);
      }
    }

    revalidatePath("/admin");
    revalidatePath("/admin/adminDashboard");
    revalidatePath("/admin/onspot-registration");
    revalidatePath("/userDashboard");
    return { success: true };
  });
}
