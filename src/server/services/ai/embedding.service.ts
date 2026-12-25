import { getGeminiClient, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "./gemini";

const EMBED_BATCH_SIZE = 20;
const MAX_RETRIES = 3;

export function normalizeVector(values: number[]): number[] {
  const norm = Math.hypot(...values);
  if (!norm) return values;
  return values.map((value) => value / norm);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedBatch(
  texts: string[],
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT"
): Promise<number[][]> {
  const ai = getGeminiClient();
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await ai.models.embedContent({
        model: EMBEDDING_MODEL,
        contents: texts.length === 1 ? texts[0] : texts,
        config: {
          taskType,
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
      });

      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== texts.length) {
        throw new Error(
          `Expected ${texts.length} embeddings, received ${embeddings.length}`
        );
      }

      return embeddings.map((embedding, index) => {
        const values = embedding.values;
        if (!Array.isArray(values) || values.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Expected ${EMBEDDING_DIMENSIONS}-dim embedding at index ${index}, got ${values?.length}`
          );
        }
        if (!values.every((value) => Number.isFinite(value))) {
          throw new Error(`Non-finite embedding value at index ${index}`);
        }
        return normalizeVector(values);
      });
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES - 1) {
        await sleep(500 * 2 ** attempt);
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Embedding request failed");
}

export async function embedQuery(text: string): Promise<number[]> {
  const [embedding] = await embedBatch([text], "RETRIEVAL_QUERY");
  return embedding;
}

export async function embedDocuments(texts: string[]): Promise<number[][]> {
  const results: number[][] = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
    const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
    if (batch.length === 0) continue;
    const embeddings = await embedBatch(batch, "RETRIEVAL_DOCUMENT");
    results.push(...embeddings);
  }
  return results;
}
