import type { Chunk, ExtractedDocument } from "./types";

export const CHUNK_CONFIG = {
  targetMinTokens: 250,
  targetMaxTokens: 350,
  maxTokens: 450,
  overlapTokens: 60,
  charsPerToken: 4,
} as const;

const TARGET_MIN_CHARS = CHUNK_CONFIG.targetMinTokens * CHUNK_CONFIG.charsPerToken;
const MAX_CHARS = CHUNK_CONFIG.maxTokens * CHUNK_CONFIG.charsPerToken;
const OVERLAP_CHARS = CHUNK_CONFIG.overlapTokens * CHUNK_CONFIG.charsPerToken;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHUNK_CONFIG.charsPerToken);
}

function splitLongBlock(block: string, maxChars: number): string[] {
  if (block.length <= maxChars) return [block];

  const sentences = block.split(/(?<=[.!?])\s+/).filter(Boolean);
  const units: string[] = [];
  let current = "";

  const pushCurrent = () => {
    if (current.trim()) units.push(current.trim());
    current = "";
  };

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      pushCurrent();
      const words = sentence.split(/\s+/).filter(Boolean);
      let piece = "";
      for (const word of words) {
        const candidate = piece ? `${piece} ${word}` : word;
        if (candidate.length <= maxChars) {
          piece = candidate;
        } else {
          if (piece) units.push(piece);
          // Hard-slice a single oversized word/token.
          if (word.length > maxChars) {
            for (let index = 0; index < word.length; index += maxChars) {
              const slice = word.slice(index, index + maxChars);
              if (slice.length === maxChars) units.push(slice);
              else piece = slice;
            }
          } else {
            piece = word;
          }
        }
      }
      if (piece) pushCurrent();
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      pushCurrent();
      current = sentence;
    }
  }

  pushCurrent();
  return units;
}

function buildUnits(text: string, maxChars: number): string[] {
  const blocks = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return blocks.flatMap((block) => splitLongBlock(block, maxChars));
}

function overlapTail(text: string): string {
  if (text.length <= OVERLAP_CHARS) return text.trim();
  const slice = text.slice(text.length - OVERLAP_CHARS);
  const firstSpace = slice.indexOf(" ");
  const trimmed = firstSpace === -1 ? slice : slice.slice(firstSpace + 1);
  return trimmed.trim();
}

export function chunkDocument(document: ExtractedDocument): Chunk[] {
  const chunks: Chunk[] = [];
  let chunkIndex = 0;

  for (const section of document.sections) {
    const units = buildUnits(section.text, MAX_CHARS);
    if (units.length === 0) continue;

    let current = "";
    let hasContent = false;

    const finalize = () => {
      if (!hasContent) return;
      const content = current.trim();
      if (content) {
        chunks.push({
          section: section.section,
          pageNumber: section.pageNumber,
          content,
          chunkIndex,
        });
        chunkIndex += 1;
      }
      current = overlapTail(content);
      hasContent = false;
    };

    for (const unit of units) {
      if (!hasContent) {
        const combined = current ? `${current}\n${unit}` : unit;
        current = combined.length <= MAX_CHARS ? combined : unit;
        hasContent = true;
      } else {
        const combined = `${current}\n${unit}`;
        if (combined.length <= MAX_CHARS) {
          current = combined;
        } else {
          finalize();
          const withOverlap = current ? `${current}\n${unit}` : unit;
          current = withOverlap.length <= MAX_CHARS ? withOverlap : unit;
          hasContent = true;
        }
      }

      if (hasContent && estimateTokens(current) >= CHUNK_CONFIG.targetMinTokens) {
        finalize();
      }
    }

    if (hasContent) {
      finalize();
    }
  }

  return chunks;
}
