import { NextResponse } from "next/server";
import { safeLogError } from "@/lib/safe-log";
import { getSession } from "@/lib/session";
import { createRateLimiter, getClientIdentifier, rateLimitPresets } from "@/lib/rate-limit";
import {
  InvalidProofFileError,
  MAX_PAYMENT_PROOF_BYTES,
  validateAndStorePaymentProof,
} from "@/lib/payment-proof-upload";
import {
  MULTIPART_OVERHEAD_BYTES,
  exceedsContentLength,
} from "@/lib/request-guards";
import { getPaymentProofSignedUrl } from "@/lib/storage/signed-urls";

const paymentProofRateLimiter = createRateLimiter({
  ...rateLimitPresets.upload,
  keyPrefix: "api:upload:payment-proof",
});

export async function GET() {
  return NextResponse.json({ ok: true });
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session?.userId) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const clientIp = getClientIdentifier(request);
    const [ipLimitResult, userLimitResult] = await Promise.all([
      paymentProofRateLimiter.limit(`ip:${clientIp}`),
      paymentProofRateLimiter.limit(`user:${session.userId}`),
    ]);
    const rateLimitResult = !ipLimitResult.success ? ipLimitResult : userLimitResult;
    if (!rateLimitResult.success) {
      const retryAfterSeconds = Math.max(1, Math.ceil((rateLimitResult.reset - Date.now()) / 1000));
      return NextResponse.json(
        { error: "Too many upload attempts. Please try again later." },
        {
          status: 429,
          headers: {
            "x-ratelimit-limit": String(rateLimitPresets.upload.maxRequests),
            "x-ratelimit-remaining": String(rateLimitResult.remaining),
            "x-ratelimit-reset": String(rateLimitResult.reset),
            "retry-after": String(retryAfterSeconds),
          },
        }
      );
    }

    if (exceedsContentLength(request, MAX_PAYMENT_PROOF_BYTES + MULTIPART_OVERHEAD_BYTES)) {
      return NextResponse.json(
        { error: "Payment proof file is too large (max 4MB)." },
        { status: 413 }
      );
    }

    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "File is required" }, { status: 400 });
    }

    const { proofPath } = await validateAndStorePaymentProof(file);
    const previewUrl = (await getPaymentProofSignedUrl(proofPath, 3600)) ?? "";

    return NextResponse.json({
      proofPath,
      proofUrl: previewUrl,
    });
  } catch (error) {
    if (error instanceof InvalidProofFileError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    safeLogError("[payment-proof upload] Unhandled error", error);
    const isKnownNetworkError = error instanceof Error && error.message === "fetch failed";
    const clientMessage = isKnownNetworkError
      ? "Unable to connect to remote storage. Please try again later."
      : "Failed to upload payment proof. Please try again.";
    return NextResponse.json({ error: clientMessage }, { status: 500 });
  }
}
