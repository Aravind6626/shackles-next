import { getStorageProvider, shouldUseDigitalOcean } from "./storage-provider";
import { createSpacesSignedGetUrl } from "./digitalocean/spaces";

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

  if (shouldUseDigitalOcean(storageProvider)) {
    try {
      return await createSpacesSignedGetUrl(pathOrUrl, 3600);
    } catch (err) {
      console.error("Error generating signed URL for key:", pathOrUrl, err);
      return null;
    }
  }

  const relativeWithinBucket = pathOrUrl.replace(/^paper-submissions\//, "");
  return `/api/files/paper-submission/${relativeWithinBucket}`;
}
