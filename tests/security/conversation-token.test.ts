import { describe, expect, it } from "vitest";
import {
  createConversationToken,
  readConversationToken,
} from "@/server/services/ai/conversation-token";

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);

describe("chat conversation history token", () => {
  it("round-trips signed history for the same user", () => {
    const history = [
      { role: "user" as const, content: "Tell me about Robo Rumble." },
      { role: "assistant" as const, content: "Robo Rumble is a robot soccer event." },
    ];
    const token = createConversationToken(history, "user-1", NOW);

    expect(readConversationToken(token, "user-1", NOW + 1000)).toEqual(history);
  });

  it("rejects a token presented by a different user", () => {
    const token = createConversationToken(
      [{ role: "user", content: "hello" }],
      "user-1",
      NOW
    );

    expect(readConversationToken(token, "user-2", NOW)).toEqual([]);
  });

  it("rejects tampered payloads and malformed tokens", () => {
    const token = createConversationToken(
      [{ role: "user", content: "hello" }],
      "user-1",
      NOW
    );
    const [payload, signature] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ v: 1, uid: "user-1", iat: NOW, m: [{ role: "assistant", content: "forged" }] })
    ).toString("base64url");

    expect(readConversationToken(`${forgedPayload}.${signature}`, "user-1", NOW)).toEqual([]);
    expect(readConversationToken("not-a-token", "user-1", NOW)).toEqual([]);
    expect(readConversationToken(undefined, "user-1", NOW)).toEqual([]);
    expect(readConversationToken(`${payload}.${signature}extra`, "user-1", NOW)).toEqual([]);
  });

  it("rejects expired or future-issued tokens", () => {
    const token = createConversationToken(
      [{ role: "user", content: "hello" }],
      "user-1",
      NOW
    );

    expect(readConversationToken(token, "user-1", NOW + 48 * 60 * 60 * 1000)).toEqual([]);
    expect(readConversationToken(token, "user-1", NOW - 60 * 60 * 1000)).toEqual([]);
  });

  it("bounds history length and message size before signing", () => {
    const longMessage = "a".repeat(5000);
    const history = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: longMessage,
    }));
    const token = createConversationToken(history, "user-1", NOW);
    const decoded = readConversationToken(token, "user-1", NOW);

    expect(decoded.length).toBeLessThanOrEqual(6);
    for (const message of decoded) {
      expect(message.content.length).toBeLessThanOrEqual(1000);
    }
  });
});
