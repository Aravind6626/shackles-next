import type { ExtractedDocument, ExtractedSection } from "../types";

function formatValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function recordLabel(record: unknown, fallback: string): string {
  if (record && typeof record === "object" && !Array.isArray(record)) {
    const obj = record as Record<string, unknown>;
    for (const key of ["title", "name", "id", "slug"]) {
      const value = formatValue(obj[key]);
      if (value) return value;
    }
  }
  return fallback;
}

function collectSections(
  value: unknown,
  baseSection: string,
  sections: ExtractedSection[]
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const label = recordLabel(item, `Item ${index + 1}`);
      const section = `${baseSection}: ${label}`;
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const record = item as Record<string, unknown>;
        const primitiveLines: string[] = [];
        const nested: Array<[string, unknown]> = [];
        for (const [key, nestedValue] of Object.entries(record)) {
          const formatted = formatValue(nestedValue);
          if (formatted) {
            primitiveLines.push(`${key}: ${formatted}`);
          } else if (nestedValue && typeof nestedValue === "object") {
            nested.push([key, nestedValue]);
          }
        }
        if (primitiveLines.length > 0) {
          sections.push({ section, text: primitiveLines.join("\n") });
        }
        for (const [key, nestedValue] of nested) {
          collectSections(nestedValue, `${section} - ${key}`, sections);
        }
      } else {
        const formatted = formatValue(item);
        if (formatted) {
          sections.push({ section, text: `${baseSection}: ${formatted}` });
        }
      }
    });
    return;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const primitiveLines: string[] = [];
    const nested: Array<[string, unknown]> = [];
    for (const [key, nestedValue] of Object.entries(record)) {
      const formatted = formatValue(nestedValue);
      if (formatted) {
        primitiveLines.push(`${key}: ${formatted}`);
      } else if (nestedValue && typeof nestedValue === "object") {
        nested.push([key, nestedValue]);
      }
    }
    if (primitiveLines.length > 0) {
      sections.push({ section: baseSection, text: primitiveLines.join("\n") });
    }
    for (const [key, nestedValue] of nested) {
      collectSections(nestedValue, baseSection === "Data" ? key : `${baseSection} - ${key}`, sections);
    }
    return;
  }

  const formatted = formatValue(value);
  if (formatted) {
    sections.push({ section: baseSection, text: formatted });
  }
}

export function extractJson(jsonText: string): ExtractedDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(
      `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const sections: ExtractedSection[] = [];
  collectSections(parsed, "Data", sections);

  // For a top-level record (e.g. a single event), using "Data" would be unhelpful.
  const normalizedSections = sections.map((section) => ({
    ...section,
    section: section.section === "Data" ? "Details" : section.section,
    text: section.text.trim(),
  }));

  const nonEmpty = normalizedSections.filter((section) => section.text.length > 0);
  if (nonEmpty.length === 0) {
    throw new Error("JSON extraction produced no readable text");
  }

  return { pageCount: 0, sections: nonEmpty };
}
