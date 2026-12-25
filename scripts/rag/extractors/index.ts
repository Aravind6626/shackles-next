import type { ManifestDocument } from "../manifest";
import type { ExtractedDocument } from "../types";
import { extractJson } from "./json.extractor";
import { extractMarkdown } from "./markdown.extractor";
import { extractPdf } from "./pdf.extractor";

export async function extractDocument(
  doc: Pick<ManifestDocument, "format">,
  bytes: Uint8Array
): Promise<ExtractedDocument> {
  if (doc.format === "pdf") {
    return extractPdf(bytes);
  }
  const text = Buffer.from(bytes).toString("utf8");
  if (doc.format === "markdown") {
    return extractMarkdown(text);
  }
  return extractJson(text);
}
