import type { ChatMessageInput } from "./types";

export const MAX_HISTORY_MESSAGES = 6;
export const MAX_HISTORY_MESSAGE_CHARS = 1000;

export function getLatestUserQuestion(messages: ChatMessageInput[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "user" && message.content.trim()) {
      return message.content.trim();
    }
  }
  return "";
}

/**
 * Returns bounded messages that occurred before the latest user question.
 * Used for both query rewriting and multi-turn generation.
 */
export function getHistoryBeforeLatestUser(
  messages: ChatMessageInput[]
): ChatMessageInput[] {
  let latestUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "user" && messages[index].content.trim()) {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex <= 0) return [];

  return messages
    .slice(0, latestUserIndex)
    .slice(-MAX_HISTORY_MESSAGES)
    .filter((message) => message.content.trim().length > 0)
    .map((message) => ({
      role: message.role,
      content: message.content.trim().slice(0, MAX_HISTORY_MESSAGE_CHARS),
    }));
}
