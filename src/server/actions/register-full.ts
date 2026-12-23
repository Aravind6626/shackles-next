'use server'

import { z } from "zod";
import { hash } from "bcryptjs";
import { BCRYPT_ROUNDS } from "@/lib/crypto-config";
import { prisma } from "@/lib/prisma";
import { getActiveYear } from "@/lib/edition";
import { createRateLimiter, rateLimitPresets } from "@/lib/rate-limit";
import { resolvePassConfig } from "@/lib/pricing";
import { indianPhoneSchema } from "@/lib/validation/phone";

const registrationRateLimiter = createRateLimiter({
  ...rateLimitPresets.auth,
  keyPrefix: "ratelimit:registration",
});

const FullRegisterSchema = z.object({
  firstName: z.string().trim().min(2).max(50),
  lastName: z.string().trim().min(1).max(50),
  email: z.string().trim().email().max(254),
  phone: indianPhoneSchema,
  collegeName: z.string().trim().min(2).max(160),
  collegeLoc: z.string().trim().min(2).max(120),
  department: z.string().trim().min(2).max(100),
  yearOfStudy: z.enum(["I", "II", "III", "IV"]),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]),
  password: z.string().min(8).max(128),
  registrationType: z.enum(["GENERAL", "WORKSHOP", "COMBO"]),
  transactionId: z.string().trim().min(4).max(100),
  proofPath: z
    .string()
    .trim()
    .regex(/^payment-proofs\/\d{4}\/\d{2}\/[a-zA-Z0-9._-]+$/, "Invalid payment proof path"),
});

export async function registerFullUser(data: unknown) {
  const result = FullRegisterSchema.safeParse(data);
  if (!result.success) {
    return { success: false, error: "Invalid Data. Please check all fields." };
  }

  const normalizedEmail = result.data.email.toLowerCase();
  const rateLimitResult = await registrationRateLimiter.limit(normalizedEmail);
  if (!rateLimitResult.success) {
    return { success: false, error: "Too many registration attempts. Please try again later." };
  }

  const { password, transactionId, proofPath, registrationType, ...personalDetails } = result.data;
  const pass = resolvePassConfig(registrationType);

  try {
    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });
    if (existing) {
      return { success: false, error: "Email already registered." };
    }

    const existingPhone = await prisma.user.findFirst({
      where: { phone: personalDetails.phone },
      select: { id: true },
    });
    if (existingPhone) {
      return { success: false, error: "Phone number already registered." };
    }

    const hashedPassword = await hash(password, BCRYPT_ROUNDS);

    await prisma.user.create({
      data: {
        ...personalDetails,
        email: normalizedEmail,
        password: hashedPassword,
        role: "APPLICANT",
        registrationType,
        payment: {
          create: {
            // Strictly server-derived price and package type.
            amount: pass.amount,
            packageType: pass.packageType,
            transactionId,
            proofUrl: "",
            proofPath,
            status: "PENDING",
            year: getActiveYear(),
          },
        },
      },
    });

    return { success: true };
  } catch (error) {
    console.error("Registration Error:", error);
    return { success: false, error: "Registration failed. Please try again." };
  }
}
