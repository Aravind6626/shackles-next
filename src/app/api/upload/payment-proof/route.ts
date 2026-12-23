import { NextResponse } from "next/server";
import { safeLogError } from "@/lib/safe-log";
import { createRateLimiter, getClientIdentifier, rateLimitPresets } from "@/lib/rate-limit";
import { auth } from "@/auth";
import {
  InvalidProofFileError,
  validateAndStorePaymentProof,
} from "@/lib/payment-proof-upload";
import { getPaymentProofSignedUrl } from "@/lib/storage/signed-urls";

const paymentProofRateLimiter = createRateLimiter({
  ...rateLimitPresets.upload,
  keyPrefix: "api:upload:payment-proof",
});

export async function GET() {
  return NextResponse.json({
    ok: true,
    message: "payment-proof upload API is running. Use POST multipart/form-data with field name 'file'.",
  });
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const clientKey = `payment-proof:${getClientIdentifier(request)}`;
    const rateLimitResult = await paymentProofRateLimiter.limit(clientKey);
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
