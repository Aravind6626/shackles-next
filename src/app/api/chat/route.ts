import { z } from "zod";
import { getSession } from "@/lib/session";
import { NextResponse } from "next/server";
import { processChatStream } from "@/server/services/ai.service";
import { readConversationToken } from "@/server/services/ai/conversation-token";
import { createRateLimiter, getClientIdentifier } from "@/lib/rate-limit";
import { exceedsContentLength } from "@/lib/request-guards";

const MAX_CHAT_BODY_BYTES = 64 * 1024; // 64 KB

const chatRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: "api:chat:ip",
});

const chatUserRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: "api:chat:user",
});

const chatRequestSchema = z.object({
  // Only the new question is accepted from the client. Earlier turns are
  // restored exclusively from the server-signed historyToken below.
  question: z.string().trim().min(1, "A question is required").max(2000),
  historyToken: z.string().max(16000).optional(),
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

    if (exceedsContentLength(req, MAX_CHAT_BODY_BYTES)) {
      return NextResponse.json(
        { error: "Request body is too large." },
        { status: 413 }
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

    const { question, historyToken } = validationResult.data;
    const session = await getSession();
    const userId = session?.userId ? String(session.userId) : "anonymous";

    if (session?.userId) {
      const userLimit = await chatUserRateLimiter.limit(`user:${userId}`);
      if (!userLimit.success) {
        const retryAfterSeconds = Math.max(1, Math.ceil((userLimit.reset - Date.now()) / 1000));
        return NextResponse.json(
          { error: "Too many messages. Please wait a moment before trying again." },
          {
            status: 429,
            headers: {
              "X-RateLimit-Limit": String(userLimit.limit),
              "X-RateLimit-Remaining": String(userLimit.remaining),
              "X-RateLimit-Reset": String(userLimit.reset),
              "Retry-After": String(retryAfterSeconds),
            },
          }
        );
      }
    }

    const trustedHistory = readConversationToken(historyToken, userId);
    const messages = [...trustedHistory, { role: "user" as const, content: question }];

    return await processChatStream({ messages, userId });
  } catch (error: unknown) {
    console.error("[Chat] Endpoint error:", error);
    return NextResponse.json(
      { error: "An unexpected error occurred. Please try again." },
      { status: 500 }
    );
  }
}
