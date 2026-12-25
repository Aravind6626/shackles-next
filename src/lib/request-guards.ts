/**
 * Early request-size guards for route handlers.
 *
 * Next.js route handlers only expose the parsed body through `request.formData()`
 * / `request.json()`, which may buffer an arbitrarily large payload before the
 * handler can inspect individual file sizes. Checking `Content-Length` first
 * rejects clearly oversized requests before parsing. Chunked requests without
 * a Content-Length still get post-parse per-file/per-field limits.
 */
export const MULTIPART_OVERHEAD_BYTES = 1024 * 1024; // 1 MB for boundaries/form fields

export function exceedsContentLength(request: Request, maxBytes: number): boolean {
  const header = request.headers.get("content-length");
  if (!header) return false;
  const parsed = Number(header);
  return Number.isFinite(parsed) && parsed > maxBytes;
}

export function payloadTooLargeResponse(message = "Request body is too large.") {
  return Response.json({ error: message }, { status: 413 });
}
