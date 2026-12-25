/**
 * Validates user- or admin-supplied URLs that will be rendered in `<a href>`.
 * Allows only:
 *   - same-origin relative paths starting with a single `/` (e.g. `/rules/event.pdf`), or
 *   - absolute `http:` / `https:` URLs.
 * Rejects `javascript:`, `data:`, `vbscript:`, protocol-relative `//...`, and malformed URLs.
 */
export function normalizeSafeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/")) {
    // Disallow protocol-relative URLs like `//evil.example/path` and backslashes.
    if (trimmed.startsWith("//") || trimmed.includes("\\")) return null;
    // Reject control characters that browsers may strip when parsing schemes.
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isSafeHref(raw: string | null | undefined): boolean {
  return normalizeSafeHref(raw) !== null;
}
