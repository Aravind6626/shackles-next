export interface ChatMessageInput {
  role: "user" | "assistant";
  content: string;
}

export interface SourceReference {
  documentId: string;
  title: string;
  section?: string;
  page?: number;
}

export interface MickeyResponse {
  answer: string;
  sources: SourceReference[];
}

export interface RetrievedChunk {
  chunkId: number;
  documentId: string | null;
  eventSlug: string;
  sourceFile: string;
  docTitle: string;
  section: string;
  pageNumber: number | null;
  chunkIndex: number | null;
  content: string;
  metadata: Record<string, unknown>;
  similarity: number;
}

export interface EvidenceItem {
  ref: string;
  source: SourceReference;
  text: string;
}
