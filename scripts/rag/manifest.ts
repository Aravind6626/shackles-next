import path from "node:path";
import { readFile } from "node:fs/promises";
import { z } from "zod";

export const KNOWLEDGE_ROOT = path.resolve(process.cwd(), "knowledge");

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const manifestDocumentSchema = z.object({
  id: z.string().regex(slugPattern, "id must be a lowercase slug"),
  title: z.string().min(1),
  path: z.string().min(1),
  type: z.enum(["event_rules", "policy", "faq", "schedule", "general"]),
  eventSlug: z.string().regex(slugPattern).nullable(),
  eventName: z.string().min(1).optional(),
  format: z.enum(["pdf", "markdown", "json"]),
  enabled: z.boolean(),
});

export const manifestSchema = z
  .object({
    version: z.literal(1),
    documents: z.array(manifestDocumentSchema).min(1),
  })
  .superRefine((manifest, ctx) => {
    const ids = new Set<string>();
    const paths = new Set<string>();

    manifest.documents.forEach((doc, index) => {
      if (ids.has(doc.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate document id: ${doc.id}`,
          path: ["documents", index, "id"],
        });
      }
      ids.add(doc.id);

      if (paths.has(doc.path)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate document path: ${doc.path}`,
          path: ["documents", index, "path"],
        });
      }
      paths.add(doc.path);

      if (
        path.isAbsolute(doc.path) ||
        doc.path.split(/[\\/]/).some((part) => part === "..")
      ) {
        ctx.addIssue({
          code: "custom",
          message: `Document path must be relative to knowledge/: ${doc.path}`,
          path: ["documents", index, "path"],
        });
      }

      const extension = path.extname(doc.path).toLowerCase();
      const expected =
        doc.format === "pdf"
          ? [".pdf"]
          : doc.format === "markdown"
            ? [".md", ".markdown"]
            : [".json"];
      if (!expected.includes(extension)) {
        ctx.addIssue({
          code: "custom",
          message: `Path extension ${extension} does not match format ${doc.format}`,
          path: ["documents", index, "path"],
        });
      }
    });
  });

export type ManifestDocument = z.infer<typeof manifestDocumentSchema>;
export type KnowledgeManifest = z.infer<typeof manifestSchema>;

export function parseManifest(raw: unknown): KnowledgeManifest {
  return manifestSchema.parse(raw);
}

export async function loadManifest(
  manifestPath = path.join(KNOWLEDGE_ROOT, "manifest.json")
): Promise<KnowledgeManifest> {
  const text = await readFile(manifestPath, "utf8");
  return parseManifest(JSON.parse(text));
}

export function resolveKnowledgePath(doc: ManifestDocument): string {
  const resolved = path.resolve(KNOWLEDGE_ROOT, ...doc.path.split("/"));
  const rootPrefix = KNOWLEDGE_ROOT.endsWith(path.sep)
    ? KNOWLEDGE_ROOT
    : KNOWLEDGE_ROOT + path.sep;
  if (!resolved.startsWith(rootPrefix)) {
    throw new Error(`Document path escapes knowledge/: ${doc.path}`);
  }
  return resolved;
}
