import { GoogleGenAI } from "@google/genai";

export const EMBEDDING_MODEL = process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001";
export const DECISION_MODEL = process.env.GEMINI_DECISION_MODEL || "gemini-decision-1";
export const LITE_MODEL = process.env.GEMINI_LITE_MODEL || "gemini-3.5-flash-lite";
export const FLASH_MODEL = process.env.GEMINI_FLASH_MODEL || "gemini-3.8-flash";

export const EMBEDDING_DIMENSIONS = 768;

declare global {
  var __shacklesGeminiClient: GoogleGenAI | undefined;
}

export function getGeminiClient(): GoogleGenAI {
  if (globalThis.__shacklesGeminiClient) return globalThis.__shacklesGeminiClient;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY");
  }

  const client = new GoogleGenAI({ apiKey });
  globalThis.__shacklesGeminiClient = client;
  return client;
}
