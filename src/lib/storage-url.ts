import { getStorageProvider, shouldUseR2 } from "./storage-provider";
import { createR2SignedGetUrl } from "./r2";

/**
 * Resolves an abstract/presentation storage reference into an actionable URL.
 * Strips any `paper-submissions/` prefix for local API routes to match the filesystem root.
 */
export async function getDownloadUrl(pathOrUrl: string | null | undefined): Promise<string | null> {
  if (!pathOrUrl) return null;

  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://") || pathOrUrl.startsWith("/api/")) {
    return pathOrUrl;
  }

  const storageProvider = getStorageProvider();

  if (shouldUseR2(storageProvider)) {
    try {
      return await createR2SignedGetUrl(pathOrUrl, 3600);
    } catch (err) {
      console.error("Error generating signed URL for key:", pathOrUrl, err);
      return null;
    }
  }

  const relativeWithinBucket = pathOrUrl.replace(/^paper-submissions\//, "");
  return `/api/files/paper-submission/${relativeWithinBucket}`;
}
