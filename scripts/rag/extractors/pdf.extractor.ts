import { extractText, getDocumentProxy } from "unpdf";
import type { ExtractedDocument, ExtractedSection } from "../types";

const DEFAULT_SECTION = "Rules and Regulations";
const BULLET_PATTERN = /^[\u2022\u25CF\u25AA\u2023\u2043\uF0B7\uF0B7\u2026•●▪◦·]\s*/;
const HEADER_PATTERN =
  /ALAGAPPA CHETTIAR|ENGNEERING|ENGINEERING AND TECHNOLOGY|Autonomous Institution|KARAIKUDI\s*-\s*630003|MECHANICAL ENGINEERING ASSOCIATION OF ACGCET/i;
const RULES_HEADER_PATTERN = /^RULES\s+AND\s+REGULATIONS$/i;

function normalizeLine(line: string): string {
  return line
    .replace(/\u00a0/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function isSectionHeading(line: string): boolean {
  if (line.length < 3 || line.length > 60) return false;
  if (BULLET_PATTERN.test(line)) return false;
  const letters = line.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return false;
  if (letters !== letters.toUpperCase()) return false;
  const words = line.split(/\s+/);
  return words.length <= 8 && !line.endsWith(",");
}

function cleanHeading(line: string): string {
  return line.replace(/[:\s;]+$/, "").trim();
}

function parsePageLines(lines: string[]): Array<{ heading?: string; block: string }> {
  const blocks: Array<{ heading?: string; block: string }> = [];
  let current = "";

  const flush = () => {
    if (current.trim()) {
      blocks.push({ block: current.trim() });
      current = "";
    }
  };

  for (const rawLine of lines) {
    const line = normalizeLine(rawLine);
    if (!line) {
      flush();
      continue;
    }
    if (HEADER_PATTERN.test(line) || RULES_HEADER_PATTERN.test(line)) {
      flush();
      continue;
    }
    if (isSectionHeading(line)) {
      flush();
      blocks.push({ heading: cleanHeading(line), block: "" });
      continue;
    }
    if (BULLET_PATTERN.test(line)) {
      flush();
      current = `- ${line.replace(BULLET_PATTERN, "").trim()}`;
      continue;
    }
    current = current ? `${current} ${line}` : line;
  }
  flush();
  return blocks;
}

export async function extractPdf(
  bytes: Uint8Array
): Promise<ExtractedDocument> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const result = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(result.text)
    ? result.text
    : [result.text as string];

  let title: string | undefined;
  const sections: ExtractedSection[] = [];
  let currentSection = DEFAULT_SECTION;
  let currentText = "";
  let headerSeen = false;

  const flushSection = (pageNumber?: number) => {
    const text = currentText.trim();
    if (text) {
      sections.push({ section: currentSection, pageNumber, text });
    }
    currentText = "";
  };

  pages.forEach((pageText, pageIndex) => {
    const pageNumber = pageIndex + 1;
    const lines = pageText.replace(/\r\n?/g, "\n").split("\n");
    const headerIndex = lines.findIndex((line) =>
      RULES_HEADER_PATTERN.test(normalizeLine(line))
    );

    let bodyLines = lines;
    if (headerIndex !== -1) {
      headerSeen = true;
      bodyLines = lines.slice(headerIndex + 1);
      if (title === undefined) {
        const firstIndex = bodyLines.findIndex((line) => normalizeLine(line));
        if (firstIndex !== -1) {
          const candidate = normalizeLine(bodyLines[firstIndex]);
          if (candidate && !BULLET_PATTERN.test(candidate) && candidate.length <= 80) {
            title = candidate;
            bodyLines.splice(firstIndex, 1);
          }
        }
      }
    } else if (headerSeen) {
      bodyLines = lines;
    } else {
      bodyLines = lines.filter((line) => {
        const normalized = normalizeLine(line);
        return !HEADER_PATTERN.test(normalized) && normalized.length > 0;
      });
    }

    const parsed = parsePageLines(bodyLines);
    let hasPageContent = false;

    for (const item of parsed) {
      if (item.heading) {
        if (hasPageContent) {
          flushSection(pageNumber);
          hasPageContent = false;
        }
        currentSection = item.heading || DEFAULT_SECTION;
        continue;
      }
      if (item.block) {
        currentText = currentText ? `${currentText}\n${item.block}` : item.block;
        hasPageContent = true;
      }
    }

    if (hasPageContent) {
      flushSection(pageNumber);
    }
  });

  if (sections.length === 0) {
    throw new Error("PDF extraction produced no readable text");
  }

  return { title, pageCount: result.totalPages, sections };
}
