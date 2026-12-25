export interface ExtractedSection {
  section: string;
  pageNumber?: number;
  text: string;
}

export interface ExtractedDocument {
  title?: string;
  pageCount: number;
  sections: ExtractedSection[];
}

export interface Chunk {
  section: string;
  pageNumber?: number;
  content: string;
  chunkIndex: number;
}
