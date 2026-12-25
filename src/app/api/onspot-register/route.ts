import { NextResponse } from "next/server";
import { hash } from "bcryptjs";
import { z } from "zod";
import { PaymentStatus, Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BCRYPT_ROUNDS } from "@/lib/crypto-config";
import { getActiveYear } from "@/lib/edition";
import { resolvePassConfig } from "@/lib/pricing";
import { indianPhoneSchema } from "@/lib/validation/phone";
import { getRegistrationWindow } from "@/lib/registration-window";
import { createRateLimiter, getClientIdentifier } from "@/lib/rate-limit";
import {
  MULTIPART_OVERHEAD_BYTES,
  exceedsContentLength,
} from "@/lib/request-guards";
import {
  InvalidProofFileError,
  MAX_PAYMENT_PROOF_BYTES,
  deleteStoredPaymentProofBestEffort,
  validateAndStorePaymentProof,
} from "@/lib/payment-proof-upload";

export const runtime = "nodejs";

const onspotApiRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: "api:onspot-register:ip",
});

const onspotAccountRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: "api:onspot-register:account",
});

const OnSpotPayloadSchema = z.object({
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
  paymentChannel: z.enum(["CASH", "ONLINE"]).default("CASH"),
  transactionId: z.string().trim().max(100).optional().default(""),
  referralSource: z.string().trim().max(120).optional().default(""),
  acceptedTerms: z.literal("true"),
});

export async function POST(request: Request) {
  const clientIp = getClientIdentifier(request);
  const rl = await onspotApiRateLimiter.limit(clientIp);
  if (!rl.success) {
    return NextResponse.json(
      { error: "Too many submissions from this network. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const registrationWindow = getRegistrationWindow("onspot");
  if (!registrationWindow.open) {
    return NextResponse.json(
      { error: registrationWindow.reason },
      { status: 403 }
    );
  }

  let storedProofPath: string | null = null;
  try {
    if (exceedsContentLength(request, MAX_PAYMENT_PROOF_BYTES + MULTIPART_OVERHEAD_BYTES)) {
      return NextResponse.json(
        { error: "Payment proof file is too large (max 4MB)." },
        { status: 413 }
      );
    }

    const formData = await request.formData();
    const raw = {
      firstName: String(formData.get("firstName") ?? ""),
      lastName: String(formData.get("lastName") ?? ""),
      email: String(formData.get("email") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      collegeName: String(formData.get("collegeName") ?? ""),
      collegeLoc: String(formData.get("collegeLoc") ?? ""),
      department: String(formData.get("department") ?? ""),
      yearOfStudy: String(formData.get("yearOfStudy") ?? ""),
      gender: String(formData.get("gender") ?? ""),
      password: String(formData.get("password") ?? ""),
      registrationType: String(formData.get("registrationType") ?? ""),
      paymentChannel: String(formData.get("paymentChannel") ?? "CASH"),
      transactionId: String(formData.get("transactionId") ?? ""),
      referralSource: String(formData.get("referralSource") ?? ""),
      acceptedTerms: String(formData.get("acceptedTerms") ?? ""),
    };

    const parsed = OnSpotPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid on-spot registration data. Please check all fields." },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const proofFileEntry = formData.get("proofFile");
    const hasProofFile = proofFileEntry instanceof File && proofFileEntry.size > 0;

    if (data.paymentChannel === "ONLINE" && !data.transactionId && !hasProofFile) {
      return NextResponse.json(
        { error: "Online payment needs a transaction reference or payment proof image." },
        { status: 400 }
      );
    }

    const normalizedEmail = data.email.toLowerCase();

    const accountRateLimit = await onspotAccountRateLimiter.limit(normalizedEmail);
    if (!accountRateLimit.success) {
      return NextResponse.json(
        { error: "Too many submissions for this email. Please wait a few minutes and try again." },
        { status: 429 }
      );
    }

    const existingByEmail = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });
    if (existingByEmail) {
      return NextResponse.json(
        { error: "Email already registered. Please use a different email." },
        { status: 409 }
      );
    }

    const existingByPhone = await prisma.user.findFirst({
      where: { phone: data.phone },
      select: { id: true },
    });
    if (existingByPhone) {
      return NextResponse.json(
        { error: "Phone number already registered. Please use a different mobile number." },
        { status: 409 }
      );
    }

    if (hasProofFile && proofFileEntry instanceof File) {
      const saved = await validateAndStorePaymentProof(proofFileEntry);
      storedProofPath = saved.proofPath;
    }

    const pass = resolvePassConfig(data.registrationType);
    const hashedPassword = await hash(data.password, BCRYPT_ROUNDS);
    const fallbackTransaction = `ONSPOT-PENDING-${Date.now()}`;

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          email: normalizedEmail,
          phone: data.phone,
          password: hashedPassword,
          collegeName: data.collegeName,
          collegeLoc: data.collegeLoc,
          department: data.department,
          yearOfStudy: data.yearOfStudy,
          gender: data.gender,
          role: Role.APPLICANT,
          registrationType: data.registrationType,
          payment: {
            create: {
              // Strictly server-derived price and package type; always PENDING.
              amount: pass.amount,
              packageType: pass.packageType,
              transactionId: data.transactionId || fallbackTransaction,
              proofUrl: "",
              proofPath: storedProofPath,
              status: PaymentStatus.PENDING,
              paymentChannel: data.paymentChannel,
              captureSource: "ON_SPOT",
              year: getActiveYear(),
            },
          },
        },
        select: { id: true },
      });

      await tx.onSpotProfile.create({
        data: {
          userId: user.id,
          referralSource: data.referralSource || null,
        },
      });

      return user;
    });

    return NextResponse.json(
      {
        success: true,
        userId: created.id,
        message: "On-spot submission received. Await admin payment verification.",
      },
      { status: 201 }
    );
  } catch (error) {
    if (storedProofPath) {
      await deleteStoredPaymentProofBestEffort(storedProofPath);
    }

    if (error instanceof InvalidProofFileError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json(
        { error: "Account already exists with this email or phone." },
        { status: 409 }
      );
    }

    console.error("[api/onspot-register] Error:", error);
    return NextResponse.json(
      { error: "Unable to submit on-spot registration right now. Please try again." },
      { status: 500 }
    );
  }
}
