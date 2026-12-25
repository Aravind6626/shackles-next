import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  embedQuery: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));

vi.mock("@/server/services/ai/embedding.service", () => ({
  embedQuery: mocks.embedQuery,
}));

vi.mock("@/server/repositories/knowledge.repository", () => ({
  searchKnowledgeChunks: mocks.searchKnowledgeChunks,
}));

import { retrieveRelevantChunks } from "@/server/services/ai/retrieval.service";

function chunk(id: number, similarity: number, documentId = "robo-rumble-rules") {
  return {
    chunkId: id,
    documentId,
    eventSlug: "robo-rumble",
    sourceFile: "events/robo-rumble/rules.pdf",
    docTitle: "Robo Rumble Rules",
    section: "Rules and Regulations",
    pageNumber: 1,
    chunkIndex: id,
    content: `chunk ${id}`,
    metadata: {},
    similarity,
  };
}

describe("retrieval service", () => {
  beforeEach(() => {
    delete process.env.RAG_TOP_K;
    delete process.env.RAG_MIN_SIMILARITY;
    mocks.embedQuery.mockReset();
    mocks.searchKnowledgeChunks.mockReset();
  });

  afterEach(() => {
    delete process.env.RAG_TOP_K;
    delete process.env.RAG_MIN_SIMILARITY;
  });

  it("embeds the query and returns top chunks with metadata", async () => {
    mocks.embedQuery.mockResolvedValue([0.1, 0.2]);
    mocks.searchKnowledgeChunks.mockResolvedValue([chunk(1, 0.92), chunk(2, 0.81)]);

    const results = await retrieveRelevantChunks({
      query: "What is the team size for Robo Rumble?",
      eventSlugs: ["robo-rumble"],
    });

    expect(mocks.embedQuery).toHaveBeenCalledWith(
      "What is the team size for Robo Rumble?"
    );
    expect(mocks.searchKnowledgeChunks).toHaveBeenCalledWith({
      embedding: [0.1, 0.2],
      limit: 4,
      eventSlugs: ["robo-rumble"],
    });
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      documentId: "robo-rumble-rules",
      section: "Rules and Regulations",
      pageNumber: 1,
    });
  });

  it("uses configurable top-k and calibrated similarity threshold", async () => {
    process.env.RAG_TOP_K = "6";
    process.env.RAG_MIN_SIMILARITY = "0.75";
    mocks.embedQuery.mockResolvedValue([0.3]);
    mocks.searchKnowledgeChunks.mockResolvedValue([
      chunk(1, 0.9),
      chunk(2, 0.7),
      chunk(3, 0.76),
    ]);

    const results = await retrieveRelevantChunks({ query: "rules" });
    expect(mocks.searchKnowledgeChunks).toHaveBeenCalledWith({
      embedding: [0.3],
      limit: 6,
      eventSlugs: undefined,
    });
    expect(results.map((item) => item.chunkId)).toEqual([1, 3]);
  });

  it("falls back to default top-k for invalid values and leaves threshold unset", async () => {
    process.env.RAG_TOP_K = "-2";
    process.env.RAG_MIN_SIMILARITY = "not-a-number";
    mocks.embedQuery.mockResolvedValue([0.4]);
    mocks.searchKnowledgeChunks.mockResolvedValue([chunk(1, 0.1)]);

    const results = await retrieveRelevantChunks({ query: "anything" });
    expect(mocks.searchKnowledgeChunks.mock.calls[0][0].limit).toBe(4);
    expect(results).toHaveLength(1);
  });
});
