import { z } from "zod";
import { getSession } from "@/lib/session";
import { NextResponse } from "next/server";
import { processChatStream } from "@/server/services/ai.service";
import { createRateLimiter, getClientIdentifier } from "@/lib/rate-limit";

const chatRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: "api:chat",
});

const chatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(2000),
      })
    )
    .min(1, "At least one message is required")
    .max(20, "Conversation history too long"),
});

export async function POST(req: Request) {
  try {
    const clientIp = getClientIdentifier(req);
    const rateLimitResult = await chatRateLimiter.limit(clientIp);
    if (!rateLimitResult.success) {
      const retryAfterSeconds = Math.max(1, Math.ceil((rateLimitResult.reset - Date.now()) / 1000));
      return NextResponse.json(
        { error: "Too many messages. Please wait a moment before trying again." },
        {
          status: 429,
          headers: {
            "X-RateLimit-Limit": String(rateLimitResult.limit),
            "X-RateLimit-Remaining": String(rateLimitResult.remaining),
            "X-RateLimit-Reset": String(rateLimitResult.reset),
            "Retry-After": String(retryAfterSeconds),
          },
        }
      );
    }

    const body = await req.json().catch(() => ({}));
    const validationResult = chatRequestSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          error: "Invalid request format",
          details: validationResult.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { messages } = validationResult.data;
    const session = await getSession();
    const userId = session?.userId ? String(session.userId) : "anonymous";

    return await processChatStream({ messages, userId });
  } catch (error: unknown) {
    console.error("[Chat] Endpoint error:", error);
    return NextResponse.json(
      { error: "An unexpected error occurred. Please try again." },
      { status: 500 }
    );
  }
}
