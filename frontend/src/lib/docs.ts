import DOCS_JSON from '../fixtures/docs.json';

/** The seven café documents from data/documents, used by the demo replays. */
export const DOCS: Record<string, string> = DOCS_JSON;

export const docLines = (name: string): string[] => (DOCS[name] ?? '').split('\n').filter((_l, i, a) => i < a.length - 1 || a[i] !== '');

/** Same rule as documents::is_header in Rust: all letters upper case, length > 2. */
export function isHeader(line: string): boolean {
  const t = line.trim();
  const letters = [...t].filter((c) => /\p{L}/u.test(c));
  return t.length > 2 && letters.length > 0 && letters.every((c) => c === c.toUpperCase());
}

/** The chunk text the Rust indexer stores for one section: "title\n\nHEADER\nbody". */
export function chunkContent(source: string, header: string): string {
  const lines = docLines(source);
  const title = lines.find((l) => l.includes('Wandering Kettle')) ?? '';
  const h = lines.findIndex((l) => l.trim() === header);
  const body: string[] = [];
  for (let i = h + 1; h >= 0 && i < lines.length; i++) {
    if (isHeader(lines[i])) break;
    body.push(lines[i]);
  }
  return `${title}\n\n${header}\n${body.join('\n').trim()}`;
}

/** 1-based line range of a section, as live::section_range computes it on the server. */
export function sectionRange(lines: string[], header: string): [number, number] {
  const h = lines.findIndex((l) => l.trim() === header);
  if (h < 0) return [1, Math.max(1, lines.length)];
  let end = h;
  for (let i = h + 1; i < lines.length; i++) {
    if (isHeader(lines[i])) break;
    if (lines[i].trim()) end = i;
  }
  return [h + 1, end + 1];
}

/** Section header of a chunk (its third line). */
export const sectionOf = (chunk: string) => chunk.split('\n')[2]?.trim() ?? '';
