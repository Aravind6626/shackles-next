import { createR2SignedGetUrl } from "@/lib/r2";
import { getStorageProvider, shouldUseR2, shouldUseLocal } from "@/lib/storage-provider";

const LOCAL_ROUTE_BY_BUCKET: Record<string, string> = {
  "payment-proofs": "/api/files/payment-proof",
  "qr-codes": "/api/files/qr-code",
};

function stripBucketPrefix(bucket: string, rawPath: string): string {
  const clean = rawPath.replace(/^\/+/, "");
  return clean.startsWith(`${bucket}/`) ? clean.slice(bucket.length + 1) : clean;
}

async function createSignedUrl(bucket: string, rawPath: string, expiresIn = 300) {
  try {
    const normalizedPath = rawPath.trim();
    if (!normalizedPath) return null;

    const storageProvider = getStorageProvider();

    if (normalizedPath.startsWith("http://") || normalizedPath.startsWith("https://")) {
      if (shouldUseR2(storageProvider)) {
        try {
          const parsed = new URL(normalizedPath);
          const key = stripBucketPrefix(bucket, decodeURIComponent(parsed.pathname || ""));
          if (key) {
            return createR2SignedGetUrl(`${bucket}/${key}`, expiresIn);
          }
        } catch {
          return null;
        }
      }
      return normalizedPath;
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    if (normalizedPath.startsWith("/api/")) {
      return `${appUrl}${normalizedPath}`;
    }

    const relativeWithinBucket = stripBucketPrefix(bucket, normalizedPath);

    if (shouldUseLocal(storageProvider)) {
      const localRoute = LOCAL_ROUTE_BY_BUCKET[bucket];
      if (!localRoute) return null;
      return `${appUrl}${localRoute}/${relativeWithinBucket}`;
    }

    if (shouldUseR2(storageProvider)) {
      return createR2SignedGetUrl(`${bucket}/${relativeWithinBucket}`, expiresIn);
    }

    return null;
  } catch {
    return null;
  }
}

export async function getPaymentProofSignedUrl(path?: string | null, expiresIn = 300) {
  if (!path) return null;
  return createSignedUrl("payment-proofs", path, expiresIn);
}

export async function getQrSignedUrl(path?: string | null, expiresIn = 300) {
  if (!path) return null;
  return createSignedUrl("qr-codes", path, expiresIn);
}
