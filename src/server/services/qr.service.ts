import crypto from "node:crypto";

export type UserQrPayload = {
  v: 1;
  type: "USER";
  uid: string;
  sid?: string;
  y: number;
};

export type TeamQrPayload = {
  v: 1;
  type: "TEAM";
  tid: string;
  eid: string;
  y: number;
};

export type QrPayload = UserQrPayload | TeamQrPayload;

export class QrPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QrPayloadError";
  }
}

function getQrSigningKey(): Buffer {
  const secret = process.env.SESSION_SECRET || process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET or AUTH_SECRET must be configured to sign/verify QR codes.");
  }
  // Domain-separated subkey so QR signatures do not reuse raw JWT signing key bytes.
  return crypto.createHmac("sha256", secret).update("shackles:qr-payload:v1").digest();
}

function signBody(bodyB64: string): string {
  return crypto
    .createHmac("sha256", getQrSigningKey())
    .update(bodyB64)
    .digest("base64url");
}

function toBase64Url(text: string) {
  return Buffer.from(text, "utf8").toString("base64url");
}

function fromBase64Url(text: string) {
  return Buffer.from(text, "base64url").toString("utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Encodes a QR payload as `<base64url(json)>.<base64url(hmac-sha256)>`.
 */
export function encodeQrPayload(payload: QrPayload): string {
  const body = toBase64Url(JSON.stringify(payload));
  const sig = signBody(body);
  return `${body}.${sig}`;
}

/**
 * Verifies the HMAC-SHA256 signature in constant time before parsing the payload.
 */
export function decodeQrPayload(data: string): QrPayload {
  const trimmed = data.trim();
  if (!trimmed) {
    throw new QrPayloadError("QR payload is empty.");
  }

  const parts = trimmed.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new QrPayloadError("Invalid or unsigned QR code.");
  }

  const [bodyB64, providedSig] = parts;
  const expectedSig = signBody(bodyB64);

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new QrPayloadError("QR signature verification failed.");
  }

  try {
    const raw = fromBase64Url(bodyB64);
    const parsed: unknown = JSON.parse(raw);

    if (!isRecord(parsed) || parsed.v !== 1 || !isString(parsed.type) || !isNumber(parsed.y)) {
      throw new QrPayloadError("Invalid or unsupported QR code.");
    }

    if (parsed.type === "USER") {
      if (!isString(parsed.uid) || !parsed.uid.trim()) {
        throw new QrPayloadError("Invalid or unsupported QR code.");
      }

      return {
        v: 1,
        type: "USER",
        uid: parsed.uid.trim(),
        sid: isString(parsed.sid) && parsed.sid.trim() ? parsed.sid.trim() : undefined,
        y: parsed.y,
      };
    }

    if (parsed.type === "TEAM") {
      if (!isString(parsed.tid) || !parsed.tid.trim() || !isString(parsed.eid) || !parsed.eid.trim()) {
        throw new QrPayloadError("Invalid or unsupported QR code.");
      }

      return {
        v: 1,
        type: "TEAM",
        tid: parsed.tid.trim(),
        eid: parsed.eid.trim(),
        y: parsed.y,
      };
    }

    throw new QrPayloadError("Invalid or unsupported QR code.");
  } catch (error) {
    if (error instanceof QrPayloadError) {
      throw error;
    }

    throw new QrPayloadError("Invalid or unsupported QR code.");
  }
}
