'use server'

import { hash } from 'bcryptjs';
import { BCRYPT_ROUNDS } from '@/lib/crypto-config';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { PaymentStatus, RegistrationType, Role, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getActiveYear } from '@/lib/edition';
import { resolvePassConfig } from '@/lib/pricing';
import { indianPhoneSchema } from '@/lib/validation/phone';
import { createRateLimiter } from '@/lib/rate-limit';

const onspotRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: 'action:onspot-register',
});

function safeRevalidatePath(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Ignore revalidation in non-request test environments.
  }
}

function getClientIpFromHeaders(store: Headers) {
  const forwarded = store.get('x-forwarded-for') || '';
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }

  const realIp = store.get('x-real-ip') || '';
  if (realIp.trim()) return realIp.trim();
  return 'unknown';
}

async function getRequestHeadersSafe() {
  try {
    return await headers();
  } catch {
    return null;
  }
}

const PublicOnSpotSchema = z.object({
  firstName: z.string().trim().min(2).max(50),
  lastName: z.string().trim().min(1).max(50),
  email: z.string().trim().email().max(254),
  phone: indianPhoneSchema,
  password: z.string().min(8).max(128),
  collegeName: z.string().trim().min(2).max(160),
  collegeLoc: z.string().trim().min(2).max(120),
  department: z.string().trim().min(2).max(100),
  yearOfStudy: z.enum(['I', 'II', 'III', 'IV']),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  registrationType: z.enum(['GENERAL', 'WORKSHOP', 'COMBO']),
  paymentChannel: z.enum(['CASH', 'ONLINE']).default('CASH'),
  transactionId: z.string().trim().max(100).optional(),
  proofPath: z
    .string()
    .trim()
    .regex(/^payment-proofs\/\d{4}\/\d{2}\/[a-zA-Z0-9._-]+$/, 'Invalid payment proof path')
    .optional(),
  referralSource: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
});

export type PublicOnSpotInput = z.infer<typeof PublicOnSpotSchema>;

export async function registerOnSpotParticipant(input: unknown) {
  const parsed = PublicOnSpotSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false as const, error: 'Invalid on-spot registration data.' };
  }

  const data = parsed.data;
  const headerStore = await getRequestHeadersSafe();
  const clientIp = headerStore ? getClientIpFromHeaders(headerStore) : 'unknown';

  // Rate limit by IP only (never include client-supplied deviceId).
  const rl = await onspotRateLimiter.limit(clientIp);
  if (!rl.success) {
    return {
      success: false as const,
      error: 'Too many submissions from this network. Please wait a few minutes and try again.',
    };
  }

  const normalizedEmail = data.email.toLowerCase();

  if (data.paymentChannel === 'ONLINE' && !data.transactionId && !data.proofPath) {
    return {
      success: false as const,
      error: 'Online payment needs transaction reference or payment proof.',
    };
  }

  const existingUserByEmail = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existingUserByEmail) {
    return { success: false as const, error: 'Email already registered. Please use a different email.' };
  }

  const existingUserByPhone = await prisma.user.findFirst({
    where: { phone: data.phone },
    select: { id: true },
  });

  if (existingUserByPhone) {
    return {
      success: false as const,
      error: 'Phone number already registered. Please use a different mobile number.',
    };
  }

  const pass = resolvePassConfig(data.registrationType as RegistrationType);
  const passwordHash = await hash(data.password, BCRYPT_ROUNDS);
  const fallbackTransaction = `ONSPOT-PENDING-${Date.now()}`;

  try {
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          email: normalizedEmail,
          phone: data.phone,
          password: passwordHash,
          collegeName: data.collegeName,
          collegeLoc: data.collegeLoc,
          department: data.department,
          yearOfStudy: data.yearOfStudy,
          gender: data.gender,
          role: Role.APPLICANT,
          registrationType: data.registrationType as RegistrationType,
          payment: {
            create: {
              // Strictly server-derived price and package type; always PENDING.
              amount: pass.amount,
              packageType: pass.packageType,
              transactionId: data.transactionId || fallbackTransaction,
              proofUrl: '',
              proofPath: data.proofPath ?? null,
              status: PaymentStatus.PENDING,
              paymentChannel: data.paymentChannel,
              captureSource: 'ON_SPOT',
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
          notes: data.notes || null,
        },
      });

      return user;
    });

    safeRevalidatePath('/admin/onspot-registration');

    return {
      success: true as const,
      userId: created.id,
      message: 'On-spot submission received. Await admin payment verification.',
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return {
        success: false as const,
        error: 'Account already exists with this email or phone.',
      };
    }

    console.error('On-spot public registration failed:', error);
    return {
      success: false as const,
      error: 'Unable to submit on-spot registration right now. Please try again.',
    };
  }
}
