import type { CSSProperties } from 'react';

/**
 * Turns a CSS declaration string into a React style object, so the screens can keep the
 * exact inline styles of the design canvas (including CSS variables and color-mix()).
 * Results are cached by string: most styles repeat on every render.
 */
const cache = new Map<string, CSSProperties>();

function camel(prop: string): string {
  if (prop.startsWith('--')) return prop; // custom properties stay as written
  const p = prop.replace(/^-(webkit|moz|ms)-/, (_m, v: string) => v[0].toUpperCase() + v.slice(1) + '-');
  return p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
}

export function sx(css: string): CSSProperties {
  const hit = cache.get(css);
  if (hit) return hit;
  const out: Record<string, string> = {};
  let depth = 0;
  let start = 0;
  const decls: string[] = [];
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) {
      decls.push(css.slice(start, i));
      start = i + 1;
    }
  }
  decls.push(css.slice(start));
  for (const d of decls) {
    const k = d.indexOf(':');
    if (k < 0) continue;
    const prop = d.slice(0, k).trim();
    const val = d.slice(k + 1).trim();
    if (prop && val) out[camel(prop)] = val;
  }
  if (cache.size > 4000) cache.clear();
  cache.set(css, out);
  return out;
}
