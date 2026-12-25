import { NextResponse } from "next/server";
import { hash } from "bcryptjs";
import { z } from "zod";
import { Prisma } from "@prisma/client";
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

const registerApiRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 30,
  keyPrefix: "api:register:ip",
});

const registerAccountRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  keyPrefix: "api:register:account",
});

const RegisterPayloadSchema = z.object({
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
  acceptedTerms: z.literal("true"),
});

export async function POST(request: Request) {
  const clientIp = getClientIdentifier(request);
  const rl = await registerApiRateLimiter.limit(clientIp);
  if (!rl.success) {
    return NextResponse.json(
      { error: "Too many registration attempts. Please try again later." },
      { status: 429 }
    );
  }

  const registrationWindow = getRegistrationWindow("online");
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
      transactionId: String(formData.get("transactionId") ?? ""),
      acceptedTerms: String(formData.get("acceptedTerms") ?? ""),
    };

    const parsed = RegisterPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid registration data. Please check all fields." },
        { status: 400 }
      );
    }

    const file = formData.get("proofFile");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Payment proof image is required." }, { status: 400 });
    }

    const data = parsed.data;
    const normalizedEmail = data.email.toLowerCase();

    const accountRateLimit = await registerAccountRateLimiter.limit(normalizedEmail);
    if (!accountRateLimit.success) {
      return NextResponse.json(
        { error: "Too many registration attempts. Please try again later." },
        { status: 429 }
      );
    }

    const existingByEmail = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });
    if (existingByEmail) {
      return NextResponse.json({ error: "Email already registered." }, { status: 409 });
    }

    const existingByPhone = await prisma.user.findFirst({
      where: { phone: data.phone },
      select: { id: true },
    });
    if (existingByPhone) {
      return NextResponse.json({ error: "Phone number already registered." }, { status: 409 });
    }

    const pass = resolvePassConfig(data.registrationType);
    const { proofPath } = await validateAndStorePaymentProof(file);
    storedProofPath = proofPath;

    const hashedPassword = await hash(data.password, BCRYPT_ROUNDS);

    await prisma.user.create({
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        email: normalizedEmail,
        phone: data.phone,
        collegeName: data.collegeName,
        collegeLoc: data.collegeLoc,
        department: data.department,
        yearOfStudy: data.yearOfStudy,
        gender: data.gender,
        password: hashedPassword,
        role: "APPLICANT",
        registrationType: data.registrationType,
        payment: {
          create: {
            // Strictly server-derived price and package type.
            amount: pass.amount,
            packageType: pass.packageType,
            transactionId: data.transactionId,
            proofUrl: "",
            proofPath,
            status: "PENDING",
            year: getActiveYear(),
          },
        },
      },
    });

    return NextResponse.json({ success: true }, { status: 201 });
  } catch (error) {
    if (storedProofPath) {
      await deleteStoredPaymentProofBestEffort(storedProofPath);
    }

    if (error instanceof InvalidProofFileError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const target = Array.isArray(error.meta?.target)
        ? error.meta.target.join(",")
        : String(error.meta?.target ?? "");
      if (target.includes("phone")) {
        return NextResponse.json({ error: "Phone number already registered." }, { status: 409 });
      }
      return NextResponse.json({ error: "Email already registered." }, { status: 409 });
    }

    console.error("[api/register] Error:", error);
    return NextResponse.json(
      { error: "Registration failed. Please try again." },
      { status: 500 }
    );
  }
}
