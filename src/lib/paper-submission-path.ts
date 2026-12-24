const MAX_SEGMENT_LENGTH = 64;

/**
 * Converts a human-readable event or team name into a safe, lowercase
 * single path segment suitable for Cloudflare R2 object keys and local paths.
 * Strips accents/diacritics, replaces unsupported characters with hyphens,
 * and falls back to the provided ID if the name yields an empty slug.
 */
export function slugifyStorageSegment(
  value: string,
  fallback: string,
  maxLength = MAX_SEGMENT_LENGTH
): string {
  const sanitize = (input: string) =>
    input
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, maxLength);

  return sanitize(value) || sanitize(fallback) || "unknown";
}

export function buildPaperSubmissionPath(params: {
  eventName: string;
  eventId: string;
  teamName: string;
  teamId: string;
  filename: string;
}): {
  eventSlug: string;
  teamSlug: string;
  relativeWithinBucket: string;
  storagePath: string;
} {
  const eventSlug = slugifyStorageSegment(params.eventName, params.eventId);
  const teamSlug = slugifyStorageSegment(params.teamName, params.teamId);
  const relativeWithinBucket = `${eventSlug}/${teamSlug}/${params.filename}`;
  return {
    eventSlug,
    teamSlug,
    relativeWithinBucket,
    storagePath: `paper-submissions/${relativeWithinBucket}`,
  };
}
