/** Helpers that read the LLM's answer: receipt rows, citations and Part C rule checks. */

export interface Hit {
  source: string;
  section: string;
  score: number;
  from: number;
  to: number;
  content: string;
  lines: string[];
  chunk_index?: number;
}

export interface ReceiptRow {
  title: string;
  price: string;
  text: string;
  cites: string[];
}

// A citation is a .txt filename inside (…), […] or 【…】 (gpt-oss sometimes uses the last two).
const CITE = /[(\[【]([^()[\]【】]*?\.txt[^()[\]【】]*?)[)\]】]/g;
const PRICE = /\$\d+(?:\.\d{2})?(?:\s*[–-]\s*\$\d+(?:\.\d{2})?)?/;

export const citedFiles = (text: string): string[] => {
  const out = new Set<string>();
  for (const m of text.matchAll(CITE)) for (const f of m[1].match(/[\w.-]+\.txt/g) ?? []) out.add(f);
  return [...out];
};

const plain = (s: string) =>
  s
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Splits a (markdown) answer into receipt rows: one per bullet, table row or paragraph.
 * A bold lead-in or "Title:" becomes the row title, the first price goes to the right.
 */
export function receiptRows(answer: string): ReceiptRow[] {
  const rows: ReceiptRow[] = [];
  let heading = '';
  for (const raw of answer.split('\n')) {
    let line = raw.trim();
    if (!line || /^\|?\s*:?-{3,}/.test(line) || /^-{3,}$/.test(line)) continue;
    if (/^#+\s/.test(line) || (/^\*\*[^*]+\*\*:?$/.test(line) && !PRICE.test(line))) {
      heading = plain(line).replace(/:$/, '');
      continue;
    }
    const cells = line.startsWith('|') ? line.split('|').map((c) => c.trim()).filter(Boolean) : null;
    if (cells && cells.length && /^(item|name|category|drink|dish)$/i.test(plain(cells[0]))) continue; // table header
    line = cells ? cells.join(' · ') : line.replace(/^([-*•]|\d+[.)])\s+/, '');
    const cites = citedFiles(line);
    let text = plain(line.replace(CITE, ''));
    let title = '';
    const bold = raw.match(/\*\*([^*]+)\*\*/);
    if (bold && raw.trim().replace(/^([-*•]|\d+[.)])\s+|^\|\s*/, '').startsWith('**')) title = plain(bold[1]).replace(/:$/, '');
    else if (cells) title = plain(cells[0]);
    else if (/^[^:]{2,40}:\s/.test(text)) title = text.slice(0, text.indexOf(':'));
    else {
      // "Mushroom toast with thyme — $6.60 (note)": the item name is the title.
      const m = text.match(/^(.{2,70}?)\s*[—–:-]+\s*\$\d/);
      if (m) title = m[1];
    }
    if (title) text = text.replace(title, '').replace(/^[\s:–—-]+/, '').replace(/^·\s*/, '');
    const price = (line.match(PRICE)?.[0] ?? '').replace(/\s*-\s*/, '–');
    if (price && title) text = text.replace(/^\(?\s*\$[\d.]+(\s*[–-]\s*\$[\d.]+)?\s*\)?[:,]?\s*/, '');
    text = text.replace(/^\((.*)\)$/, '$1').replace(/\s+([.,])/g, '$1');
    // A line that is only a citation, e.g. "(menu_food.txt)", covers the rows above it.
    if (!title && !price && cites.length && !text.replace(/[.\s]/g, '')) {
      for (let i = rows.length - 1; i >= 0 && !rows[i].cites.length; i--) rows[i].cites = cites;
      if (rows.length) continue;
    }
    if (!title && heading) title = heading;
    rows.push({ title: title || '', price, text, cites });
  }
  return rows;
}

/** Renders the little markdown LLM answers use: **bold**, `code`, # headings, bullets. */
export function mdInline(text: string): (string | { b: string } | { code: string })[] {
  const out: (string | { b: string } | { code: string })[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? { b: m[1] } : { code: m[2] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Picks which retrieved hit a citation of `file` in `rowText` most likely refers to. */
export function hitFor(file: string, rowText: string, hits: Hit[]): Hit | undefined {
  const same = hits.filter((h) => h.source === file);
  if (same.length < 2) return same[0];
  const words = new Set(rowText.toLowerCase().match(/[a-z]{3,}/g) ?? []);
  const score = (h: Hit) => (h.section.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => words.has(w) || words.has(w.replace(/s$/, ''))).length;
  return [...same].sort((a, b) => score(b) - score(a))[0];
}

export const FALLBACK = "I don't have enough information in our café documents to answer that.";

export interface Check {
  ok: boolean;
  text: string;
}

/** What the visualizer can verify about an answer against RAG_SYSTEM_PROMPT's five rules. */
export function ruleChecks(answer: string, hits: Hit[]): { checks: Check[]; rules: number[]; note: string } {
  const best = hits.reduce((m, h) => Math.max(m, h.score), 0);
  const cites = citedFiles(answer);
  const usedFallback = /don.?t have enough information/i.test(answer);
  const declined = /(only (help|answer|assist)|can only|outside|not related|unrelated)/i.test(answer) && !cites.length;
  const unknown = cites.filter((f) => !hits.some((h) => h.source === f));
  const checks: Check[] = [];
  const rules: number[] = [];

  checks.push(
    best >= 0.55
      ? { ok: true, text: `Best relevance ${best.toFixed(2)}: the context is on topic` }
      : { ok: false, text: `Best relevance only ${best.toFixed(2)}: the context is weak` },
  );
  if (declined) {
    checks.push({ ok: true, text: 'Declined politely: not a café question (rule 5)' });
    rules.push(0, 4);
  } else if (usedFallback) {
    checks.push({ ok: true, text: 'Used the fixed fallback sentence (rule 3)' });
    rules.push(1, 2);
  } else {
    checks.push({ ok: true, text: 'Answered from the retrieved chunks (rule 1)' });
    rules.push(0, 3);
  }
  if (cites.length && !unknown.length) {
    checks.push({ ok: true, text: `Cited ${cites.join(', ')} (rule 2)` });
    if (!rules.includes(1)) rules.push(1);
  } else if (unknown.length) checks.push({ ok: false, text: `Cites ${unknown.join(', ')}, which was not retrieved` });
  else if (!declined) checks.push({ ok: false, text: 'No filename citation found (rule 2)' });
  else checks.push({ ok: true, text: 'Did not answer from prior knowledge (rule 1)' });

  const note = declined ? 'off-topic question declined' : usedFallback ? 'missing info admitted, no guessing' : cites.length ? 'answered from context and cited' : 'answered, but without citations';
  return { checks, rules: [...new Set(rules)].sort(), note };
}
