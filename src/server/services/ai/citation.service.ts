import type { EvidenceItem, SourceReference } from "./types";

function parseCitationMarker(inner: string): string[] | null {
  const trimmed = inner.trim();
  if (!/^S\d+(?:\s*,\s*S?\d+)*$/i.test(trimmed)) return null;
  return trimmed.split(",").map((part) => {
    const digits = part.trim().replace(/^S/i, "");
    return `S${digits}`;
  });
}

function isPotentialCitationPrefix(content: string): boolean {
  return /^\s*(?:S\d*(?:\s*,\s*S?\d*)*)?\s*$/i.test(content);
}

/**
 * Removes streamed [S#] citation markers from visible text and records which
 * evidence references were actually cited. Holds partial markers across chunks.
 */
export class CitationStreamFilter {
  private buffer = "";
  private cited: string[] = [];
  private citedSet = new Set<string>();

  push(delta: string): string {
    this.buffer += delta;
    return this.drain(false);
  }

  flush(): string {
    return this.drain(true);
  }

  getCitedRefs(): string[] {
    return [...this.cited];
  }

  private recordRefs(refs: string[]) {
    for (const ref of refs) {
      if (!this.citedSet.has(ref)) {
        this.citedSet.add(ref);
        this.cited.push(ref);
      }
    }
  }

  private drain(final: boolean): string {
    let output = "";

    while (this.buffer.length > 0) {
      const openIndex = this.buffer.indexOf("[");
      if (openIndex === -1) {
        output += this.buffer;
        this.buffer = "";
        break;
      }

      output += this.buffer.slice(0, openIndex);
      this.buffer = this.buffer.slice(openIndex);

      const closeIndex = this.buffer.indexOf("]");
      if (closeIndex === -1) {
        const inner = this.buffer.slice(1);
        if (!final && isPotentialCitationPrefix(inner)) break;
        if (final) {
          output += this.buffer;
          this.buffer = "";
          break;
        }
        output += "[";
        this.buffer = this.buffer.slice(1);
        continue;
      }

      const inner = this.buffer.slice(1, closeIndex);
      const refs = parseCitationMarker(inner);
      if (refs) {
        this.recordRefs(refs);
        this.buffer = this.buffer.slice(closeIndex + 1);
        continue;
      }

      output += "[";
      this.buffer = this.buffer.slice(1);
    }

    return output;
  }
}

export function resolveSources(
  evidence: EvidenceItem[],
  citedRefs: string[]
): SourceReference[] {
  const byRef = new Map(evidence.map((item) => [item.ref, item.source]));
  const seen = new Set<string>();
  const sources: SourceReference[] = [];

  for (const ref of citedRefs) {
    const source = byRef.get(ref);
    if (!source) continue;
    const key = `${source.documentId}|${source.section ?? ""}|${source.page ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push(source);
  }

  return sources;
}
