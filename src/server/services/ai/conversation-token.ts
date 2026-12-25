import { createHmac, timingSafeEqual } from "node:crypto";
import {
  MAX_HISTORY_MESSAGE_CHARS,
  MAX_HISTORY_MESSAGES,
} from "./conversation";
import type { ChatMessageInput } from "./types";

const TOKEN_VERSION = 1;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_TOKEN_LENGTH = 16_000;

interface ConversationTokenPayload {
  v: number;
  uid: string;
  iat: number;
  m: ChatMessageInput[];
}

function getSigningKey(): Buffer {
  const secret = process.env.AUTH_SECRET || process.env.SESSION_SECRET;
  const master =
    secret && secret.length > 0
      ? secret
      : process.env.NODE_ENV === "production"
        ? (() => {
            throw new Error("Missing AUTH_SECRET or SESSION_SECRET for chat history signing");
          })()
        : "shackles-dev-chat-history-secret";
  // Domain-separated subkey so chat history tokens do not reuse raw JWT signing key bytes.
  return createHmac("sha256", master).update("shackles:chat-history:v1").digest();
}

function sign(encodedPayload: string, key: Buffer): string {
  return createHmac("sha256", key).update(encodedPayload).digest("base64url");
}

export function sanitizeHistoryMessages(messages: unknown): ChatMessageInput[] {
  if (!Array.isArray(messages)) return [];
  const sanitized: ChatMessageInput[] = [];

  for (const item of messages) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const role = record.role;
    const content = record.content;
    if (role !== "user" && role !== "assistant") continue;
    if (typeof content !== "string") continue;

    const trimmed = content.trim().slice(0, MAX_HISTORY_MESSAGE_CHARS);
    if (!trimmed) continue;
    sanitized.push({ role, content: trimmed });
  }

  return sanitized.slice(-MAX_HISTORY_MESSAGES);
}

/**
 * Creates an HMAC-signed, bounded conversation snapshot. The client may store
 * and return this opaque token, but cannot forge or edit assistant turns.
 */
export function createConversationToken(
  messages: ChatMessageInput[],
  userId: string,
  now: number = Date.now()
): string {
  const payload: ConversationTokenPayload = {
    v: TOKEN_VERSION,
    uid: userId,
    iat: now,
    m: sanitizeHistoryMessages(messages),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign(encodedPayload, getSigningKey());
  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies and decodes a conversation token. Returns an empty history for any
 * missing, tampered, expired, or cross-user token rather than trusting it.
 */
export function readConversationToken(
  token: string | undefined | null,
  userId: string,
  now: number = Date.now()
): ChatMessageInput[] {
  if (!token || token.length > MAX_TOKEN_LENGTH) return [];

  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) return [];

  const encodedPayload = token.slice(0, separator);
  const providedSignature = token.slice(separator + 1);
  const expectedSignature = sign(encodedPayload, getSigningKey());

  const providedBuffer = Buffer.from(providedSignature, "utf8");
  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  if (
    providedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    return [];
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    ) as Partial<ConversationTokenPayload>;

    if (decoded.v !== TOKEN_VERSION) return [];
    if (decoded.uid !== userId) return [];
    if (typeof decoded.iat !== "number" || !Number.isFinite(decoded.iat)) return [];
    if (decoded.iat > now + CLOCK_SKEW_MS || now - decoded.iat > TOKEN_TTL_MS) {
      return [];
    }

    return sanitizeHistoryMessages(decoded.m);
  } catch {
    return [];
  }
}
