import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getStorageProvider, shouldUseR2, shouldUseLocal } from "@/lib/storage-provider";
import { deleteFromR2, uploadToR2 } from "@/lib/r2";

export const MAX_PAYMENT_PROOF_BYTES = 4 * 1024 * 1024; // 4 MB

export class InvalidProofFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidProofFileError";
  }
}

function hasValidImageMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return true;
  }
  // GIF: GIF87a or GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") return true;

  return false;
}

/**
 * Validates image magic bytes, re-encodes to WebP via sharp (stripping EXIF and
 * neutralizing polyglot payloads), and writes to private local storage or DO Spaces.
 * Returns the persistent object key (`payment-proofs/YYYY/MM/<uuid>.webp`).
 */
export async function validateAndStorePaymentProof(file: File): Promise<{
  proofPath: string;
  localRelativeUrl: string | null;
}> {
  if (file.size === 0) {
    throw new InvalidProofFileError("Payment proof file is empty.");
  }
  if (file.size > MAX_PAYMENT_PROOF_BYTES) {
    throw new InvalidProofFileError("File too large (max 4MB).");
  }

  const rawBytes = Buffer.from(await file.arrayBuffer());
  if (!hasValidImageMagicBytes(rawBytes)) {
    throw new InvalidProofFileError("Only valid PNG, JPEG, WebP, or GIF images are allowed.");
  }

  let sanitizedBuffer: Buffer;
  try {
    sanitizedBuffer = await sharp(rawBytes, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new InvalidProofFileError("Uploaded file could not be decoded as a valid image.");
  }

  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const filename = `${randomUUID()}.webp`;
  const relativeWithinBucket = `${year}/${month}/${filename}`;
  const proofPath = `payment-proofs/${relativeWithinBucket}`;

  const storageProvider = getStorageProvider();

  if (shouldUseLocal(storageProvider)) {
    const fileDir = path.join(process.cwd(), "storage", "uploads", "payment-proofs", year, month);
    await fs.mkdir(fileDir, { recursive: true });
    await fs.writeFile(path.join(fileDir, filename), sanitizedBuffer);
    return {
      proofPath,
      localRelativeUrl: `/api/files/payment-proof/${relativeWithinBucket}`,
    };
  }

  if (shouldUseR2(storageProvider)) {
    await uploadToR2({
      key: proofPath,
      body: sanitizedBuffer,
      contentType: "image/webp",
      upsert: false,
    });
    return { proofPath, localRelativeUrl: null };
  }

  throw new Error("Unsupported storage provider configuration.");
}

/**
 * Deletes a stored payment proof if a subsequent DB write fails (best-effort rollback).
 */
export async function deleteStoredPaymentProofBestEffort(proofPath: string) {
  try {
    const storageProvider = getStorageProvider();

    if (shouldUseR2(storageProvider)) {
      if (!proofPath.startsWith("payment-proofs/")) return;
      await deleteFromR2(proofPath);
      return;
    }

    if (!shouldUseLocal(storageProvider)) return;
    const stripped = proofPath.replace(/^payment-proofs\//, "");
    const segments = stripped.split("/");
    if (segments.some((s) => !s || s === ".." || s === ".")) return;
    const root = path.resolve(process.cwd(), "storage", "uploads", "payment-proofs");
    const target = path.resolve(root, ...segments);
    if (!target.startsWith(root + path.sep)) return;
    await fs.unlink(target);
  } catch {
    // Best-effort cleanup only.
  }
}
