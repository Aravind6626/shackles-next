'use server'

import { prisma } from "@/lib/prisma";
import { sendResetEmail } from "@/lib/email"; 
import crypto from "crypto";
import { hash } from "bcryptjs";
import { z } from "zod";
import { headers } from "next/headers";
import { BCRYPT_ROUNDS } from "@/lib/crypto-config";
import {
  createRateLimiter,
  getClientIdentifierFromHeaders,
  rateLimitPresets,
} from "@/lib/rate-limit";

// M6: Rate limiter for password reset requests (per-account and per-IP)
const resetRateLimiter = createRateLimiter({
  ...rateLimitPresets.auth,
  keyPrefix: "ratelimit:password-reset:account",
});

const resetIpRateLimiter = createRateLimiter({
  ...rateLimitPresets.authIp,
  keyPrefix: "ratelimit:password-reset:ip",
});

const resetSubmitRateLimiter = createRateLimiter({
  ...rateLimitPresets.authIp,
  keyPrefix: "ratelimit:password-reset-submit:ip",
});

// ----------------------------------------------------
// Action 1: Request Password Reset (Send Email)
// ----------------------------------------------------

export async function requestPasswordReset(prevState: unknown, formData: FormData) {
  const email = formData.get("email") as string;

  // FIX 14: Proper email validation to prevent rate limit bypass via malformed variants
  const emailSchema = z.string().trim().email().max(254);
  const emailResult = emailSchema.safeParse(email);
  if (!emailResult.success) {
    return { success: false, error: "Please enter a valid email.", message: "" };
  }
  const normalizedEmail = emailResult.data.toLowerCase();

  // M6: Rate limit by normalized email and client IP to prevent spam/abuse
  const clientIp = getClientIdentifierFromHeaders(await headers());
  const [accountLimitResult, ipLimitResult] = await Promise.all([
    resetRateLimiter.limit(normalizedEmail),
    resetIpRateLimiter.limit(clientIp),
  ]);
  if (!accountLimitResult.success || !ipLimitResult.success) {
    return { success: false, error: "Too many requests. Please try again later.", message: "" };
  }

  try {
    // 1. Check if user exists
    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    
    // Security: If user doesn't exist, don't tell them. Fake success to stop hackers scanning emails.
    if (!user) {
      // Don't leak user existence
      return { success: true, message: "If an account exists, we sent a reset link to your email.", error: "" };
    }

    // C4: Generate a secure random token and hash it before storing
    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");
    
    // Set expiry to 15 minutes from now
    const expiry = new Date(Date.now() + 15 * 60 * 1000); 

    // 3. Save hashed token to DB (raw token is sent in the email)
    await prisma.user.update({
      where: { id: user.id },
      data: { 
        resetToken: hashedToken,
        resetTokenExpiry: expiry
      }
    });

    // 4. Send the Email with the RAW token (not the hash).
    // Always return the same generic response so SMTP failures cannot enumerate accounts.
    const sendResult = await sendResetEmail(normalizedEmail, rawToken);
    if (!sendResult.success) {
      console.error("Forgot Password Email Dispatch Failed");
    }

    return {
      success: true,
      message: "If an account exists, we sent a reset link to your email.",
      error: "",
    };

  } catch (error) {
    console.error("Forgot Password Error:", error);
    return { success: false, error: "Something went wrong.", message: "" };
  }
}

// ----------------------------------------------------
// Action 2: Reset Password (Updates DB)
// ----------------------------------------------------

const passwordResetSchema = z.object({
  token: z.string().min(10).max(256),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128, "Password must be at most 128 characters"),
  confirmPassword: z.string().min(8, "Password must be at least 8 characters").max(128, "Password must be at most 128 characters"),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

export async function resetPassword(prevState: unknown, formData: FormData) {
  // Convert formData to object for validation
  const rawData = {
    token: formData.get("token"),
    newPassword: formData.get("newPassword"),
    confirmPassword: formData.get("confirmPassword"),
  };

  const validation = passwordResetSchema.safeParse(rawData);

  if (!validation.success) {
    return {
      success: false,
      error: validation.error.issues.map(e => e.message).join(", "),
      message: ""
    };
  }

  const { token, newPassword } = validation.data;

  const requestIp = getClientIdentifierFromHeaders(await headers());
  const submitLimit = await resetSubmitRateLimiter.limit(requestIp);
  if (!submitLimit.success) {
    return { success: false, error: "Too many requests. Please try again later.", message: "" };
  }

  try {
    // C4: Hash the incoming token before querying the DB
    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

    // 1. Find user with this hashed token
    const user = await prisma.user.findUnique({
      where: { resetToken: hashedToken }
    });

    if (!user) {
      return { success: false, error: "Invalid or expired reset token.", message: "" };
    }

    // 2. Check if token is expired
    if (!user.resetTokenExpiry || new Date() > user.resetTokenExpiry) {
      return { success: false, error: "This reset link has expired. Please request a new one.", message: "" };
    }

    // 3. Hash new password with centralized cost factor
    const hashedPassword = await hash(newPassword, BCRYPT_ROUNDS);

    // 4. Atomically consume the token, update password, and invalidate existing sessions.
    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.user.updateMany({
        where: {
          id: user.id,
          resetToken: hashedToken,
          resetTokenExpiry: { gt: now },
        },
        data: {
          password: hashedPassword,
          resetToken: null,
          resetTokenExpiry: null,
          sessionVersion: { increment: 1 },
        },
      });
      if (res.count === 0) return false;
      await tx.session.deleteMany({ where: { userId: user.id } });
      return true;
    });

    if (!updated) {
      return { success: false, error: "Invalid or expired reset token.", message: "" };
    }

    // Success response should ideally redirect, but we'll return success: true
    // creating a success message for UI to handle redirect or show link
    return { success: true, message: "Password reset successfully! You can now login.", error: "" };

  } catch (error) {
    console.error("Reset Password Error:", error);
    return { success: false, error: "Failed to reset password. Please try again.", message: "" };
  }
}
