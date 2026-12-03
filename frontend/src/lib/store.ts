import { useEffect, useState } from 'react';
import { DOCS, docLines, isHeader, sectionRange } from './docs';

/** One point of the Qdrant collection, as GET /api/store returns it (no vector). */
export interface StoredChunk {
  id: number;
  source: string;
  chunk_index: number;
  section: string;
  from: number;
  to: number;
  chars: number;
  content: string;
}

export interface StoreInfo {
  collection: string;
  dims: number;
  distance: string;
  points: StoredChunk[];
  source: 'live' | 'demo';
}

/** The same chunks the Rust indexer stores, rebuilt from the bundled documents (demo mode). */
function demoStore(): StoreInfo {
  const points: StoredChunk[] = [];
  for (const source of Object.keys(DOCS).sort()) {
    const lines = docLines(source);
    const title = lines.find((l) => l.includes('Wandering Kettle')) ?? '';
    lines.forEach((l) => {
      if (!isHeader(l) || l.includes('Wandering Kettle')) return;
      const section = l.trim();
      const [from, to] = sectionRange(lines, section);
      const content = `${title}\n\n${lines.slice(from - 1, to).join('\n')}`;
      points.push({ id: points.length, source, chunk_index: points.filter((p) => p.source === source).length, section, from, to, chars: content.length, content });
    });
  }
  return { collection: 'cafe_chunked', dims: 768, distance: 'Cosine', points, source: 'demo' };
}

let cached: StoreInfo | null = null;

/** Every chunk stored in Qdrant: live from the server when it answers, else rebuilt locally. */
export function useStore(live: boolean | null): StoreInfo {
  const [info, setInfo] = useState<StoreInfo>(() => cached ?? demoStore());
  useEffect(() => {
    if (!live || cached) return;
    let alive = true;
    fetch('/api/store')
      .then((r) => r.json())
      .then((j) => {
        if (!alive || !j.ok || !Array.isArray(j.points)) return;
        cached = { collection: j.collection, dims: j.dims, distance: j.distance, points: j.points, source: 'live' };
        setInfo(cached);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [live]);
  return info;
}

export const chunkKey = (source: string, chunk_index: number | null | undefined) => `${source}#${chunk_index ?? 0}`;
