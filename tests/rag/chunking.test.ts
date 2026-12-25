import { describe, expect, it } from "vitest";
import { CHUNK_CONFIG, chunkDocument, estimateTokens } from "../../scripts/rag/chunker";
import type { ExtractedDocument } from "../../scripts/rag/types";
import { validateChunks } from "../../scripts/rag/validate";
import type { ManifestDocument } from "../../scripts/rag/manifest";

function doc(format: ManifestDocument["format"] = "markdown"): ManifestDocument {
  return {
    id: "sample-doc",
    title: "Sample Document",
    path: "faqs/sample.md",
    type: "faq",
    eventSlug: null,
    format,
    enabled: true,
  };
}

describe("chunker", () => {
  it("keeps small sections as a single chunk with section metadata", () => {
    const extracted: ExtractedDocument = {
      pageCount: 1,
      sections: [
        {
          section: "Rules and Regulations",
          pageNumber: 1,
          text: "- Each team may consist of up to 4 members.\n- The match lasts 5 minutes.",
        },
      ],
    };

    const chunks = chunkDocument(extracted);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      section: "Rules and Regulations",
      pageNumber: 1,
      chunkIndex: 0,
    });
    expect(chunks[0].content).toContain("up to 4 members");
    expect(chunks[0].content).not.toContain("RULES AND REGULATIONS");
  });

  it("splits long sections under the maximum and keeps overlap", () => {
    const sentences = Array.from(
      { length: 40 },
      (_, index) =>
        `Rule ${index + 1}: Participants must follow safety requirement number ${index + 1} carefully.`
    );
    const extracted: ExtractedDocument = {
      pageCount: 2,
      sections: [
        {
          section: "Detailed Rules",
          pageNumber: 1,
          text: sentences.slice(0, 25).join(" "),
        },
        {
          section: "Eligibility",
          pageNumber: 2,
          text: sentences.slice(25).join(" "),
        },
      ],
    };

    const chunks = chunkDocument(extracted);
    expect(chunks.length).toBeGreaterThan(2);

    chunks.forEach((chunk, index) => {
      expect(chunk.chunkIndex).toBe(index);
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(
        CHUNK_CONFIG.maxTokens
      );
      expect(chunk.content.length).toBeGreaterThan(0);
    });

    const detailed = chunks.filter((chunk) => chunk.section === "Detailed Rules");
    expect(detailed.length).toBeGreaterThan(1);
    expect(detailed.every((chunk) => chunk.pageNumber === 1)).toBe(true);

    const eligibility = chunks.filter((chunk) => chunk.section === "Eligibility");
    expect(eligibility.length).toBeGreaterThan(0);
    expect(eligibility.every((chunk) => chunk.pageNumber === 2)).toBe(true);

    // Consecutive chunks in the same section overlap by roughly 50-70 tokens.
    const first = detailed[0].content;
    const second = detailed[1].content;
    const overlapProbe = first.slice(-120).trim().split(/\s+/).slice(-4).join(" ");
    expect(second).toContain(overlapProbe);
  });

  it("passes chunk validation for valid chunks and rejects empty chunks", () => {
    const extracted: ExtractedDocument = {
      pageCount: 1,
      sections: [{ section: "Rules", pageNumber: 1, text: "A valid rule." }],
    };
    const chunks = chunkDocument(extracted);
    expect(() => validateChunks(doc(), chunks)).not.toThrow();
    expect(() =>
      validateChunks(doc(), [{ ...chunks[0], content: "   " }])
    ).toThrow(/empty/);
  });
});
