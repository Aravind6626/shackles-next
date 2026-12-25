'use server'

import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { headers } from "next/headers";
import {
  createRateLimiter,
  getClientIdentifierFromHeaders,
  rateLimitPresets,
} from "@/lib/rate-limit";
import { getSession } from "@/lib/session";

const contactAccountRateLimiter = createRateLimiter({
  ...rateLimitPresets.registration,
  keyPrefix: "ratelimit:contact-form:account",
});

const contactIpRateLimiter = createRateLimiter({
  ...rateLimitPresets.authIp,
  keyPrefix: "ratelimit:contact-form:ip",
});

const ContactSchema = z.object({
  name: z.string().trim().min(2, "Name is too short").max(120),
  email: z.string().trim().email("Invalid email address").max(254),
  mobile: z.string().trim().min(10, "Mobile number must be at least 10 digits").max(20),
  message: z.string().trim().min(10, "Message is too short").max(4000),
});

export async function submitContactForm(data: unknown) {
  const result = ContactSchema.safeParse(data);

  if (!result.success) {
    return { success: false, error: result.error.issues[0].message };
  }

  const { name, email, mobile, message } = result.data;
  const normalizedEmail = email.toLowerCase();

  const clientIp = getClientIdentifierFromHeaders(await headers());
  const [accountLimitResult, ipLimitResult] = await Promise.all([
    contactAccountRateLimiter.limit(normalizedEmail),
    contactIpRateLimiter.limit(clientIp),
  ]);
  if (!accountLimitResult.success || !ipLimitResult.success) {
    return { success: false, error: "Too many requests. Please try again later." };
  }

  try {
    // Only link a message to a user account when the caller holds an authenticated session.
    const session = await getSession();
    const userId = session?.userId ? String(session.userId) : undefined;

    await prisma.contactMessage.create({
      data: {
        name,
        email: normalizedEmail,
        mobile,
        message,
        userId,
      },
    });

    return { success: true };
  } catch (error) {
    console.error("Contact Form Error:", error);
    return { success: false, error: "Failed to send message. Please try again." };
  }
}
