import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runIngestion } from "../../scripts/rag/ingest";
import { chunkDocument } from "../../scripts/rag/chunker";
import { extractDocument } from "../../scripts/rag/extractors";
import { extractMarkdown } from "../../scripts/rag/extractors/markdown.extractor";
import { extractJson } from "../../scripts/rag/extractors/json.extractor";
import { extractPdf } from "../../scripts/rag/extractors/pdf.extractor";
import {
  loadManifest,
  parseManifest,
  resolveKnowledgePath,
  type KnowledgeManifest,
} from "../../scripts/rag/manifest";
import type { KnowledgeIngestionRepository, StoredDocumentState } from "@/server/repositories/knowledge.repository";
import type { ExtractedDocument } from "../../scripts/rag/types";
import { validateChunks, validateExtractedDocument } from "../../scripts/rag/validate";

function sampleManifest(enabled = true): KnowledgeManifest {
  return parseManifest({
    version: 1,
    documents: [
      {
        id: "sample-policy",
        title: "Sample Policy",
        path: "symposium/sample-policy.md",
        type: "policy",
        eventSlug: null,
        format: "markdown",
        enabled,
      },
    ],
  });
}

function createFakeRepository() {
  const states = new Map<string, StoredDocumentState & { chunks: unknown[] }>();
  const repository: KnowledgeIngestionRepository = {
    getDocumentState: vi.fn(async (id: string) => {
      const state = states.get(id);
      return state
        ? {
            id: state.id,
            sourcePath: state.sourcePath,
            contentHash: state.contentHash,
            status: state.status,
            version: state.version,
          }
        : null;
    }),
    listActiveDocumentIds: vi.fn(async () =>
      [...states.values()]
        .filter((state) => state.status === "active")
        .map((state) => state.id)
    ),
    replaceDocument: vi.fn(async ({ document, chunks }) => {
      const previous = states.get(document.id);
      states.set(document.id, {
        id: document.id,
        sourcePath: document.sourcePath,
        contentHash: document.contentHash,
        status: "active",
        version: previous ? previous.version + 1 : 1,
        chunks,
      });
    }),
    deactivateDocument: vi.fn(async (id: string) => {
      const state = states.get(id);
      if (state) {
        state.status = "inactive";
        state.chunks = [];
      }
    }),
  };
  return { repository, states };
}

const fakeExtractor = async (
  _doc: unknown,
  bytes: Uint8Array
): Promise<ExtractedDocument> => ({
  pageCount: 0,
  sections: [
    {
      section: "Policy",
      text: Buffer.from(bytes).toString("utf8"),
    },
  ],
});

const fakeEmbedChunks = async (_doc: unknown, chunks: { content: string }[]) =>
  chunks.map(() => Array.from({ length: 768 }, () => 0.1));

describe("manifest", () => {
  it("loads and validates the real knowledge manifest", async () => {
    const manifest = await loadManifest();
    expect(manifest.documents).toHaveLength(19);
    const enabled = manifest.documents.filter((doc) => doc.enabled);
    expect(enabled).toHaveLength(19);

    const pdfDocuments = enabled.filter((doc) => doc.format === "pdf");
    expect(pdfDocuments).toHaveLength(12);
    pdfDocuments.forEach((doc) => {
      expect(doc.type).toBe("event_rules");
      expect(doc.path).toMatch(/^events\/[a-z0-9-]+\/rules\.pdf$/);
      expect(resolveKnowledgePath(doc)).toContain(path.join("knowledge", "events"));
    });

    const markdownDocuments = enabled.filter((doc) => doc.format === "markdown");
    expect(markdownDocuments).toHaveLength(6);
    markdownDocuments.forEach((doc) => {
      expect(doc.path).toMatch(/^(symposium|faqs)\/[a-z0-9-]+\.md$/);
    });

    const schedule = enabled.filter((doc) => doc.type === "schedule");
    expect(schedule).toHaveLength(1);
    expect(schedule[0]).toMatchObject({
      id: "event-schedule",
      path: "schedules/event-schedule.json",
      format: "json",
      eventSlug: null,
    });
  });

  it("rejects duplicate ids and traversal paths", () => {
    expect(() =>
      parseManifest({
        version: 1,
        documents: [
          {
            id: "dup",
            title: "A",
            path: "faqs/a.md",
            type: "faq",
            eventSlug: null,
            format: "markdown",
            enabled: true,
          },
          {
            id: "dup",
            title: "B",
            path: "faqs/b.md",
            type: "faq",
            eventSlug: null,
            format: "markdown",
            enabled: true,
          },
        ],
      })
    ).toThrow(/Duplicate document id/);

    expect(() =>
      parseManifest({
        version: 1,
        documents: [
          {
            id: "escape",
            title: "Escape",
            path: "../secret.txt",
            type: "general",
            eventSlug: null,
            format: "markdown",
            enabled: true,
          },
        ],
      })
    ).toThrow();
  });
});

describe("extractors and real PDF ingestion validation", () => {
  it("extracts the Robo Rumble PDF rules and validates chunks", async () => {
    const manifest = await loadManifest();
    const doc = manifest.documents.find((item) => item.id === "robo-rumble-rules");
    expect(doc).toBeDefined();
    const bytes = await readFile(
      resolveKnowledgePath(doc!)
    );
    const extracted = await extractPdf(new Uint8Array(bytes));
    expect(extracted.title).toBe("ROBO RUMBLE");
    expect(extracted.pageCount).toBe(1);
    const totalText = extracted.sections.map((section) => section.text).join(" ");
    expect(totalText).toContain("Each team may consist of up to 4 members");
    expect(totalText).not.toContain("RULES AND REGULATIONS");
    validateExtractedDocument(doc!, extracted);
    const chunks = chunkDocument(extracted);
    validateChunks(doc!, chunks);
    expect(chunks.every((chunk) => chunk.pageNumber === 1)).toBe(true);
  });

  it("extracts markdown sections using heading hierarchy", () => {
    const extracted = extractMarkdown(
      "# Symposium\n\nGeneral info.\n\n## Registration\n\nPolicy details.\n\n### Fees\n\n- Fee item one\n- Fee item two"
    );
    expect(extracted.sections.map((section) => section.section)).toEqual([
      "Symposium",
      "Symposium > Registration",
      "Symposium > Registration > Fees",
    ]);
    expect(extracted.sections[2].text).toContain("- Fee item one");
  });

  it("extracts JSON arrays into labelled sections", () => {
    const extracted = extractJson(
      JSON.stringify({
        events: [
          { name: "Robo Rumble", venue: "Hall A" },
          { name: "Sky Shot", venue: "Ground" },
        ],
      })
    );
    expect(extracted.sections.map((section) => section.section)).toEqual([
      "events: Robo Rumble",
      "events: Sky Shot",
    ]);
    expect(extracted.sections[0].text).toContain("venue: Hall A");
  });

  it("extracts and validates the symposium, FAQ, and schedule documents", async () => {
    const manifest = await loadManifest();
    const nonPdfDocuments = manifest.documents.filter(
      (doc) => doc.enabled && doc.format !== "pdf"
    );
    expect(nonPdfDocuments).toHaveLength(7);

    for (const doc of nonPdfDocuments) {
      const bytes = await readFile(resolveKnowledgePath(doc));
      const extracted = await extractDocument(doc, new Uint8Array(bytes));
      validateExtractedDocument(doc, extracted);
      const chunks = chunkDocument(extracted);
      validateChunks(doc, chunks);
      expect(chunks.length).toBeGreaterThan(0);
    }

    const registrationDoc = nonPdfDocuments.find(
      (doc) => doc.id === "registration-policy"
    )!;
    const registration = await extractDocument(
      registrationDoc,
      new Uint8Array(await readFile(resolveKnowledgePath(registrationDoc)))
    );
    const registrationText = registration.sections
      .map((section) => section.text)
      .join("\n");
    expect(registrationText).toContain("₹299");
    expect(registrationText).toContain("₹199");
    expect(registrationText).toContain("₹449");
    expect(registrationText).toContain("non-refundable");

    const scheduleDoc = nonPdfDocuments.find(
      (doc) => doc.id === "event-schedule"
    )!;
    const schedule = await extractDocument(
      scheduleDoc,
      new Uint8Array(await readFile(resolveKnowledgePath(scheduleDoc)))
    );
    const scheduleText = schedule.sections
      .map((section) => `${section.section}\n${section.text}`)
      .join("\n");
    expect(scheduleText).toContain("ROBO RUMBLE");
    expect(scheduleText).toContain("2027-01-02");
    expect(scheduleText).toContain("DAY2");
    expect(scheduleText).toContain("venue: Murugappa Hall");
    expect(scheduleText).toContain("venue: Virtual Lab");
  });
});

describe("runIngestion", () => {
  it("ingests once, skips unchanged content, and keeps previous state on failure", async () => {
    const manifest = sampleManifest();
    const { repository, states } = createFakeRepository();
    const embedChunks = vi.fn(fakeEmbedChunks);
    let fileContent = "# Policy\n\nFirst verified policy text.";

    const deps = {
      repository,
      readFile: async () => Buffer.from(fileContent),
      extractDocument: fakeExtractor,
      embedChunks,
    };

    const first = await runIngestion(manifest, deps);
    expect(first.failures).toBe(0);
    expect(first.entries[0].status).toBe("ingested");
    expect(embedChunks).toHaveBeenCalledTimes(1);
    expect(repository.replaceDocument).toHaveBeenCalledTimes(1);
    expect(states.get("sample-policy")?.version).toBe(1);

    const second = await runIngestion(manifest, deps);
    expect(second.entries[0].status).toBe("skipped");
    expect(embedChunks).toHaveBeenCalledTimes(1);
    expect(repository.replaceDocument).toHaveBeenCalledTimes(1);

    fileContent = "# Policy\n\nUpdated verified policy text.";
    const third = await runIngestion(manifest, deps);
    expect(third.entries[0].status).toBe("ingested");
    expect(embedChunks).toHaveBeenCalledTimes(2);
    expect(states.get("sample-policy")?.version).toBe(2);
    const previousHash = states.get("sample-policy")?.contentHash;
    const previousChunks = states.get("sample-policy")?.chunks;

    fileContent = "# Policy\n\nThis update fails during embedding.";
    embedChunks.mockRejectedValueOnce(new Error("embedding unavailable"));
    const failed = await runIngestion(manifest, deps);
    expect(failed.failures).toBe(1);
    expect(failed.entries[0].status).toBe("failed");
    expect(states.get("sample-policy")?.contentHash).toBe(previousHash);
    expect(states.get("sample-policy")?.chunks).toEqual(previousChunks);
  });

  it("deactivates documents removed or disabled from the manifest", async () => {
    const { repository } = createFakeRepository();
    const enabledManifest = sampleManifest(true);
    const deps = {
      repository,
      readFile: async () => Buffer.from("Policy content long enough to ingest."),
      extractDocument: fakeExtractor,
      embedChunks: vi.fn(fakeEmbedChunks),
    };

    await runIngestion(enabledManifest, deps);
    const disabledManifest = sampleManifest(false);
    const report = await runIngestion(disabledManifest, deps);
    expect(report.entries.some((entry) => entry.status === "deactivated")).toBe(true);
    expect(repository.deactivateDocument).toHaveBeenCalledWith("sample-policy");
  });

  it("supports dry-run without embedding or repository mutations", async () => {
    const { repository } = createFakeRepository();
    const embedChunks = vi.fn(fakeEmbedChunks);
    const report = await runIngestion(
      sampleManifest(),
      {
        repository,
        readFile: async () => Buffer.from("Policy content long enough to ingest."),
        extractDocument: fakeExtractor,
        embedChunks,
      },
      { dryRun: true }
    );
    expect(report.failures).toBe(0);
    expect(report.entries[0]).toMatchObject({ status: "dry-run", chunks: 1 });
    expect(embedChunks).not.toHaveBeenCalled();
    expect(repository.replaceDocument).not.toHaveBeenCalled();
  });
});
