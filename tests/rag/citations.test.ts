import { describe, expect, it } from "vitest";
import {
  CitationStreamFilter,
  resolveSources,
} from "@/server/services/ai/citation.service";
import {
  buildEvidenceContext,
  NO_EVIDENCE_FALLBACK,
} from "@/server/services/ai/generation.service";
import type { EvidenceItem } from "@/server/services/ai/types";

const evidence: EvidenceItem[] = [
  {
    ref: "S1",
    source: {
      documentId: "robo-rumble-rules",
      title: "Robo Rumble Rules",
      section: "Rules and Regulations",
      page: 1,
    },
    text: "Each team may consist of up to 4 members.",
  },
  {
    ref: "S2",
    source: {
      documentId: "robo-rumble-rules",
      title: "Robo Rumble Rules",
      section: "Rules and Regulations",
      page: 1,
    },
    text: "Each match has a time limit of 5 minutes.",
  },
  {
    ref: "S3",
    source: {
      documentId: "structured:event:1:availability",
      title: "Event data: Robo Rumble (2026)",
      section: "Availability",
    },
    text: "Remaining participant slots: 2",
  },
];

describe("citation streaming filter", () => {
  it("removes citation markers split across chunks and records refs", () => {
    const filter = new CitationStreamFilter();
    expect(filter.push("Teams can have up to 4 members [S")).toBe(
      "Teams can have up to 4 members "
    );
    expect(filter.push("1]. Each match lasts 5 minutes [S2, S3].")).toBe(
      ". Each match lasts 5 minutes ."
    );
    expect(filter.flush()).toBe("");
    expect(filter.getCitedRefs()).toEqual(["S1", "S2", "S3"]);
  });

  it("preserves non-citation brackets and flushes incomplete markers", () => {
    const filter = new CitationStreamFilter();
    expect(filter.push("[note] rule [S1] and [abc] ")).toBe(
      "[note] rule  and [abc] "
    );
    expect(filter.push("partial [S")).toBe("partial ");
    expect(filter.flush()).toBe("[S");
    expect(filter.getCitedRefs()).toEqual(["S1"]);
  });
});

describe("citation resolution", () => {
  it("returns deduplicated sources in citation order and ignores unknown refs", () => {
    const sources = resolveSources(evidence, ["S3", "S1", "S2", "S9"]);
    expect(sources).toEqual([
      {
        documentId: "structured:event:1:availability",
        title: "Event data: Robo Rumble (2026)",
        section: "Availability",
      },
      {
        documentId: "robo-rumble-rules",
        title: "Robo Rumble Rules",
        section: "Rules and Regulations",
        page: 1,
      },
    ]);
  });

  it("returns no sources when no citations were used", () => {
    expect(resolveSources(evidence, [])).toEqual([]);
  });

  it("formats evidence context with refs and source metadata", () => {
    const context = buildEvidenceContext(evidence);
    expect(context).toContain("[S1] Robo Rumble Rules (Rules and Regulations, page 1)");
    expect(context).toContain("up to 4 members");
    expect(context).toContain("[S3] Event data: Robo Rumble (2026) (Availability)");
  });

  it("provides a safe fallback message when no evidence exists", () => {
    expect(NO_EVIDENCE_FALLBACK).toMatch(/could not find verified information/i);
  });
});
