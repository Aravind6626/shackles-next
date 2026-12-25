import type { ExtractedDocument, ExtractedSection } from "../types";

const DEFAULT_SECTION = "Introduction";
const LIST_LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*)/;

function normaliseLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

export function extractMarkdown(markdown: string): ExtractedDocument {
  const lines = normaliseLines(markdown);
  const sections: ExtractedSection[] = [];
  const headingStack: Array<{ level: number; title: string }> = [];
  let paragraphLines: string[] = [];
  let listBlock: string[] = [];
  let currentSection = DEFAULT_SECTION;
  let currentText = "";

  const sectionName = () =>
    headingStack.length > 0
      ? headingStack.map((heading) => heading.title).join(" > ")
      : DEFAULT_SECTION;

  const flushBlock = () => {
    if (paragraphLines.length > 0) {
      currentText = currentText
        ? `${currentText}\n${paragraphLines.join(" ")}`
        : paragraphLines.join(" ");
      paragraphLines = [];
    }
    if (listBlock.length > 0) {
      currentText = currentText
        ? `${currentText}\n${listBlock.join("\n")}`
        : listBlock.join("\n");
      listBlock = [];
    }
  };

  const flushSection = () => {
    flushBlock();
    const text = currentText.trim();
    if (text) {
      sections.push({ section: currentSection, text });
    }
    currentText = "";
  };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      flushSection();
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      while (
        headingStack.length > 0 &&
        headingStack[headingStack.length - 1].level >= level
      ) {
        headingStack.pop();
      }
      headingStack.push({ level, title });
      currentSection = sectionName();
      continue;
    }

    if (!line.trim()) {
      flushBlock();
      continue;
    }

    if (LIST_LINE.test(line)) {
      if (paragraphLines.length > 0) flushBlock();
      listBlock.push(line.trim());
      continue;
    }

    if (listBlock.length > 0) flushBlock();
    paragraphLines.push(line.trim());
  }

  flushSection();

  if (sections.length === 0) {
    throw new Error("Markdown extraction produced no readable text");
  }

  return { pageCount: 0, sections };
}
