import { useState } from 'react';
import { AppIcon, AskBar, Cursors, Header, Legend, Ribbon, type CursorSpec } from '../components/Chrome';
import { HistoryPanel, StoreBrowser } from '../components/Panels';
import { first, useRun, type Ev } from '../lib/api';
import { hitFor, receiptRows, type Hit } from '../lib/answer';
import { ragDemo } from '../fixtures';
import { useHistory } from '../lib/history';
import { STEP_MS, usePulse, useStepper, useTyped } from '../lib/player';
import { IDLE_CAPTION, liveFor, statusFor, type ScreenProps } from '../lib/screen';
import { chunkKey, useStore } from '../lib/store';
import { sx } from '../lib/sx';
import { fit } from '../lib/geo';
import { AGENTS, C, DIM, DIM_WIN, DOT, glass, glow, HIDDEN, ink, MONO, PILL, SHOWN, WIN, WIN_BAR } from '../lib/theme';

/**
 * The routed RAG flow (live::rag_routed). The steps are not a fixed script: they are built
 * from the events the backend sends, so the page only shows what the backend really did.
 *   memory  earlier turns of this browser's session were loaded
 *   route   the LLM router decided: search the documents, or answer directly
 *   embed → scan → rank   only for café questions
 *   pick → open → read → copy → collect   only for chunks that passed the relevance cutoff
 *   llm → answer
 */
type StageKey = 'ask' | 'memory' | 'route' | 'embed' | 'scan' | 'rank' | 'empty' | 'pick' | 'open' | 'read' | 'copy' | 'collect' | 'llm' | 'answer';

const STAGE_NAME: Record<StageKey, string> = {
  ask: 'Ask', memory: 'Memory', route: 'Route', embed: 'Embed', scan: 'Search', rank: 'Rank', empty: 'No match',
  pick: 'Pick hits', open: 'Open docs', read: 'Read', copy: 'Copy', collect: 'Collect', llm: 'LLM', answer: 'Answer',
};

// Geometry in design pixels (see lib/geo).
const ICON = { router: 96, embed: 216, qdrant: 336, llm: 456, history: 576 };
const iconY = (top: number) => top + 36;
const LIST_TOP = 206; // first row of the store list
const ROW = 26;
const VISIBLE = 12;
const rowY = (i: number) => LIST_TOP + i * ROW + ROW / 2;
const MAX_DOCS = 5; // live::MAX_USED: never more readers than used chunks
const ROUTE_TEXT: Record<string, string> = { cafe: 'café question → search the documents', smalltalk: 'small talk → answer directly, no search', off_topic: 'off-topic → decline, no search' };

interface Candidate {
  source: string;
  chunk_index: number;
  score: number;
  section: string;
  from: number;
  to: number;
  used: boolean;
}

export default function RagFlow({ theme, setTheme, backend }: ScreenProps) {
  // ?q=... in the address asks that question as soon as the page loads (shareable links).
  const [asked, setAsked] = useState<{ q: string; saved?: Ev[] } | null>(() => {
    const q = new URLSearchParams(window.location.search).get('q')?.trim();
    return q ? { q: q.slice(0, 500) } : null;
  });
  const [loop, setLoop] = useState(0);
  const [panel, setPanel] = useState<'store' | 'history' | null>(() => {
    const p = new URLSearchParams(window.location.search).get('panel');
    return p === 'store' || p === 'history' ? p : null;
  });
  const idle = asked === null;
  const { live, blocker } = liveFor('rag', backend);
  const run = useRun('rag', asked?.q ?? null, live, ragDemo, loop, asked?.saved ?? null);
  const store = useStore(live);
  const history = useHistory(live === true);

  const ask = (q: string, saved?: Ev[]) => {
    setAsked({ q, saved });
    setLoop((n) => n + 1);
    setPanel(null);
  };

  // ── What the backend has reported so far ──
  const ev = run.events;
  const start = first(ev, 'start');
  const q: string = start?.question ?? asked?.q ?? '';
  const memory: { q: string; a: string }[] = first(ev, 'memory')?.turns ?? [];
  const route = first(ev, 'route');
  const emb = first(ev, 'embedded');
  const hitsEv = first(ev, 'hits');
  const prompt = first(ev, 'prompt');
  const answer = first(ev, 'answer');
  const hits: Hit[] = (hitsEv?.hits ?? []).slice(0, MAX_DOCS);
  const queries: string[] = emb?.texts ?? (emb?.text ? [emb.text] : []);
  const candidates: Candidate[] = hitsEv?.candidates ?? hits.map((h) => ({ ...h, chunk_index: h.chunk_index ?? 0, used: true }));
  const llmModel: string = start?.llm_model ?? 'openai/gpt-oss-120b';
  const rawCut = start?.cutoff ?? { min_score: 0.65, max_gap: 0.04 };
  const cutoff = { min_score: Number(rawCut.min_score).toFixed(2), max_gap: Number(rawCut.max_gap).toFixed(2) }; // f32 on the wire
  const searched = route ? route.route === 'cafe' : !!emb;

  // ── Agents: exactly the workers the backend started for this question ──
  // Search agents (one per query) and reader agents (one per document with a used chunk).
  // Older saved runs and the demo have no agent events: derive the same split from the hits.
  const spawnSearch = ev.find((e) => e.type === 'agents' && e.phase === 'search');
  const spawnRead = ev.find((e) => e.type === 'agents' && e.phase === 'read');
  const searchers: { id: number; task: string }[] = spawnSearch?.agents ?? (hitsEv ? (queries.length ? queries : [q]).map((t, i) => ({ id: i + 1, task: t })) : []);
  const docsFromHits = [...new Set(hits.map((h) => h.source))];
  const readers: { id: number; task: string }[] = spawnRead?.agents ?? docsFromHits.map((d, i) => ({ id: searchers.length + i + 1, task: d }));
  const docs = readers.map((r) => r.task).slice(0, MAX_DOCS);
  const readerOf = (source: string) => readers.find((r) => r.task === source);
  const agentOf = (source: string) => docs.indexOf(source);
  const colorOf = (id: number) => AGENTS[(id - 1) % AGENTS.length];
  const agentEv = (id: number, step: string) => ev.find((e) => e.type === 'agent' && e.id === id && e.step === step);
  const usedKeys = new Set(hits.map((h) => chunkKey(h.source, h.chunk_index)));
  const collected = first(ev, 'collected');

  // Document windows share the right-hand column: as many as there are readers.
  const winGap = 12;
  const winH = docs.length ? Math.min(216, Math.floor((680 - (docs.length - 1) * winGap) / docs.length)) : 216;
  const winTop = (i: number) => 96 + i * (winH + winGap);
  const docRows = Math.max(2, Math.floor((winH - 56) / 20)); // lines visible in one window
  const slots = Math.max(1, Math.min(MAX_DOCS, hits.length || 3)); // one basket slot per used chunk
  const slotX = (i: number) => 170 + ((i + 0.5) * 528) / slots;

  // ── Stages, in the order the events arrived ──
  const stages: StageKey[] = ['ask'];
  if (memory.length) stages.push('memory');
  if (route) stages.push('route');
  if (searched && emb) stages.push('embed');
  if (searched && hitsEv) {
    stages.push('scan', 'rank');
    if (hits.length) stages.push('pick', 'open', 'read', 'copy', 'collect');
    else stages.push('empty');
  }
  if (prompt) stages.push('llm');
  if (answer) stages.push('answer');

  const readMs = (h: Hit | undefined) => Math.min(4200, Math.max(1400, (h?.lines.length ?? 20) * 70));
  const searchMs = (id: number) => Number(agentEv(id, 'done')?.ms ?? 0);
  const longestRead = Math.max(0, ...docs.map((d) => readMs(hits.find((h) => h.source === d))));
  const typingMs = q.length * 55 + 900;
  const step = useStepper({
    count: idle ? 1 : run.status === 'done' ? stages.length : stages.length + 1,
    ready: (s) => !idle && s < stages.length,
    finished: run.status === 'done',
    dwell: (s) => {
      const k = stages[s];
      if (k === 'ask') return Math.max(STEP_MS * 0.8, typingMs);
      if (k === 'scan') return Math.max(STEP_MS, 2800);
      if (k === 'read') return longestRead + 1400;
      if (k === 'answer') return STEP_MS * 2;
      return STEP_MS;
    },
    onEnd: () => {}, // stay on the answer until the next question
    resetKey: `${run.source}|${run.question}|${loop}`,
  });
  const stage: StageKey = idle ? 'ask' : (stages[step] ?? 'ask');
  const at = (k: StageKey) => !idle && stage === k;
  const reached = (k: StageKey) => !idle && stages.indexOf(k) >= 0 && stages.indexOf(k) <= step;
  const typedQ = useTyped(q, at('ask'), 1, 55);
  const pulse = usePulse(`${loop}-${step}-${run.question}`);
  const status = statusFor(run, live, blocker);

  const n = hits.length;
  const N = store.points.length;
  const captions: Record<StageKey, string> = {
    ask: 'You ask a question in the search bar',
    memory: `Coordinator loads the last ${memory.length} turn${memory.length === 1 ? '' : 's'} of this conversation from the history file`,
    route: route ? `LLM router (${route.ms} ms): ${ROUTE_TEXT[route.route] ?? route.route}` : 'LLM router decides whether the documents are needed',
    embed: queries.length > 1 ? `Embedder turns the ${queries.length} parts of the question into ${queries.length} vectors (${emb?.dims ?? 768}-d), one search each` : `Embedder turns the search query "${queries[0] ?? q}" into a ${emb?.dims ?? 768}-d vector`,
    scan:
      searchers.length > 1
        ? `${searchers.length} search agents run in parallel, one per query, each comparing its vector with all ${N} stored chunks`
        : `1 search agent compares the query vector with all ${N} stored chunks (cosine similarity)`,
    rank: `Top ${candidates.length} by score: ${n} pass the cutoff (≥ ${cutoff.min_score} and within ${cutoff.max_gap} of ${searchers.length > 1 ? 'their query’s' : 'the'} best)`,
    empty: `No chunk passed the cutoff (best ${candidates[0]?.score.toFixed(2) ?? '–'}): no reader agent is started, no document is opened`,
    pick:
      docs.length > 1
        ? `${docs.length} reader agents start in parallel, one per document, and click their chunk${n === 1 ? '' : 's'}`
        : `1 reader agent starts (only ${docs[0] ?? 'one document'} is needed) and clicks its chunk${n === 1 ? '' : 's'}`,
    open: `${docs.length === 1 ? 'The reader opens' : `${docs.length} readers open`} ${docs.join(', ')}`,
    read: `${docs.length === 1 ? 'The reader scrolls' : 'Each reader scrolls'} through the whole document (${docs.map((d) => `${agentEv(readerOf(d)?.id ?? -1, 'read')?.lines ?? hits.find((h) => h.source === d)?.lines.length ?? '?'} lines`).join(', ')})`,
    copy: `${docs.length === 1 ? 'The reader selects' : 'Readers select'} the matching section${n === 1 ? '' : 's'} and click${docs.length === 1 ? 's' : ''} Copy`,
    collect: `${n} copied section${n === 1 ? '' : 's'}${collected ? ` (${collected.chars} characters)` : ''} go into the context basket`,
    llm: searched
      ? `Coordinator sends the question + ${n} chunk${n === 1 ? '' : 's'}${memory.length ? ` + ${memory.length} earlier turns` : ''} to the LLM`
      : `Coordinator sends the question${memory.length ? ` + ${memory.length} earlier turns` : ''} straight to the LLM (no documents)`,
    answer: run.source === 'live' ? 'Answer appears above the search bar and is saved to the history' : 'Answer appears above the search bar (demo runs are not saved)',
  };

  // ── Store list: stored order while scanning, ranked by score afterwards ──
  const candKey = new Map(candidates.map((c) => [chunkKey(c.source, c.chunk_index), c]));
  const ranked = reached('rank');
  const list = ranked
    ? [
        // used chunks first, then the other scored candidates, then everything else
        ...[...candidates.filter((c) => c.used), ...candidates.filter((c) => !c.used)]
          .map((c) => store.points.find((p) => chunkKey(p.source, p.chunk_index) === chunkKey(c.source, c.chunk_index)))
          .filter((p) => !!p),
        ...store.points.filter((p) => !candKey.has(chunkKey(p.source, p.chunk_index))),
      ]
    : store.points;
  const listShift = at('scan') ? Math.max(0, N - VISIBLE) * ROW : 0;
  const rowOf = (h: Hit) => list.findIndex((p) => p && p.source === h.source && p.chunk_index === h.chunk_index);

  // ── Cursors ──
  const coord: Record<StageKey, [number, number, string]> = {
    ask: [1004, 832, 'reading the question'],
    memory: [70, iconY(ICON.history), `recalling ${memory.length} turn${memory.length === 1 ? '' : 's'}`],
    route: [70, iconY(ICON.router), route ? `route: ${route.route}` : 'asking the router'],
    embed: [70, iconY(ICON.embed), 'embedding the query'],
    scan: [70, iconY(ICON.qdrant), `scanning ${N} chunks`],
    rank: [718, 236, 'ranking by score'],
    empty: [718, 236, 'nothing above the cutoff'],
    pick: [718, 236, `launching ${docs.length} agent${docs.length === 1 ? '' : 's'}`],
    open: [640, 150, 'supervising'],
    read: [640, 150, 'supervising'],
    copy: [640, 150, 'supervising'],
    collect: [440, 590, 'collecting context'],
    llm: [70, iconY(ICON.llm), answer ? 'asking the LLM' : 'waiting for the LLM'],
    answer: [718, 440, 'answer delivered'],
  };
  const firstHitOf = (d: string) => hits.find((h) => h.source === d);
  // A search agent works on the store list while the store is scanned and ranked.
  const searchPos = (k: number): [number, number, number, string] => {
    const a = searchers[k];
    const done = agentEv(a.id, 'done');
    if (at('scan')) return [300, rowY(1 + k * 3), 1, `searching "${a.task}"`];
    if (at('rank')) return [300, rowY(1 + k * 2), 1, done ? `found ${done.found} · best ${Number(done.best).toFixed(2)} · ${searchMs(a.id)} ms` : 'results in'];
    return [300 + k * 120, rowY(k), 0, 'finished'];
  };
  const agentPos = (i: number): [number, number, number, string] => {
    const d = docs[i];
    const h = d ? firstHitOf(d) : undefined;
    if (!d || !h || !reached('pick')) return [470, 190, 0, 'waiting'];
    if (at('pick')) {
      const r = rowOf(h);
      return [580, rowY(Math.max(0, r)), 1, `clicked #${list[r]?.id ?? '?'} · ${h.section}`];
    }
    if (at('open')) return [1010, winTop(i) + 18, 1, `opening ${d}`];
    if (at('read')) return [1396, winTop(i) + winH - 26, 1, `reading ${agentEv(readers[i].id, 'read')?.lines ?? h.lines.length} lines`];
    if (at('copy')) return [1330, winTop(i) + 18, 1, `copied ${hits.filter((x) => x.source === d).map((x) => `L${x.from}–${x.to}`).join(', ')}`];
    if (at('collect')) return [slotX(hits.indexOf(h)), 590, 1, `returning ${agentEv(readers[i].id, 'copy')?.chars ?? ''} chars`];
    return [slotX(i), 590, 0, 'done'];
  };
  const cursors: CursorSpec[] = idle
    ? []
    : [
        { x: coord[stage][0], y: coord[stage][1], op: 1, color: C.purple, label: `Coordinator · ${coord[stage][2]}`, delay: 0, z: 30 },
        // Only the agents the backend started for this question: none for small talk,
        // one search agent per query, one reader agent per opened document.
        ...searchers.map((a, k) => {
          const p = searchPos(k);
          return { x: p[0], y: p[1], op: p[2], color: colorOf(a.id), label: `Search agent ${a.id} · ${p[3]}`, delay: 0.15 + k * 0.12, z: 28 - k };
        }),
        ...docs.map((_, i) => {
          const a = readers[i];
          const p = agentPos(i);
          return { x: p[0], y: p[1], op: p[2], color: colorOf(a.id), label: `Reader ${a.id} · ${p[3]}`, delay: at('pick') ? 0.3 + i * 0.25 : at('open') ? i * 0.15 : 0.1 + i * 0.1, z: 24 - i };
        }),
      ];

  // The question travels as a leaf token.
  const TOKEN: Partial<Record<StageKey, [number, number, string]>> = {
    ask: [640, 838, 'question'],
    memory: [114, iconY(ICON.history) + 6, 'question + history'],
    route: [114, iconY(ICON.router) + 6, 'question'],
    embed: [114, iconY(ICON.embed) + 6, queries.length > 1 ? `${queries.length} queries → ${queries.length} vectors` : `text → ${emb?.dims ?? 768}-d vector`],
    scan: [590, 190, queries.length > 1 ? `${queries.length} query vectors` : 'query vector'],
    rank: [590, 190, queries.length > 1 ? `${queries.length} query vectors` : 'query vector'],
    llm: [114, iconY(ICON.llm) + 6, searched ? `question + ${n} chunks` : 'question'],
    answer: [700, 418, 'answer'],
  };
  const tk = TOKEN[stage];

  const qdrantShown = searched && reached('scan');
  const qWin = !qdrantShown ? HIDDEN : ['scan', 'rank', 'empty', 'pick', 'collect', 'llm'].includes(stage) ? SHOWN : 'transform:none;' + DIM_WIN;
  const rows = answer ? receiptRows(answer.text) : [];
  const sources = new Set(rows.flatMap((r) => r.cites));
  const ticket = String(1000 + ([...q].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 9000)).padStart(4, '0');
  const askEnabled = live !== null;
  const skipped = route && route.route !== 'cafe';
  const pop = (on: boolean) =>
    `position: absolute; left: 132px; width: 300px; padding: 12px 14px; border-radius: 14px; background: ${glass(84)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px); transition: opacity .4s; z-index: 9; opacity: ${on ? 1 : 0}; pointer-events: none;`;

  return (
    <>
      <Header tab="rag" stepNo={idle ? 0 : step + 1} stepTotal={Math.max(1, stages.length)} caption={idle ? IDLE_CAPTION : captions[stage]} theme={theme} setTheme={setTheme} status={status} />
      <Ribbon names={idle ? ['Ask'] : [...stages.map((k) => STAGE_NAME[k]), ...(run.status === 'done' ? [] : ['…'])]} step={idle ? -1 : step} />

      <AppIcon kind="router" name="LLM router" top={ICON.router} ring={at('route') ? glow(C.purple) : ''} dim={at('route') || idle ? '' : DIM} />
      <AppIcon kind="embed" name={skipped ? 'Embedder · skipped' : 'Embedder'} top={ICON.embed} ring={at('embed') ? glow(C.purple) : ''} dim={at('embed') || idle ? '' : DIM} />
      <AppIcon
        kind="qdrant"
        name={skipped ? 'Qdrant · skipped' : 'Qdrant Store'}
        top={ICON.qdrant}
        ring={at('scan') || at('rank') ? glow(C.purple) : ''}
        dim={at('scan') || at('rank') || idle ? '' : DIM}
        onClick={() => setPanel(panel === 'store' ? null : 'store')}
        title={`Browse all ${N} chunks stored in Qdrant`}
      />
      <AppIcon kind="llm" name="Groq LLM" top={ICON.llm} ring={at('llm') ? glow(C.purple) : ''} dim={at('llm') || idle ? '' : DIM} />
      <AppIcon
        kind="history"
        name="History"
        top={ICON.history}
        ring={at('memory') ? glow(C.purple) : ''}
        dim={at('memory') || idle ? '' : DIM}
        onClick={() => setPanel(panel === 'history' ? null : 'history')}
        title="Past questions and answers (conversation memory)"
      />

      {/* Pop-ups next to the services */}
      <div style={sx(fit(pop(at('memory')) + ` top: ${ICON.history - 118}px;`))}>
        <div style={sx('font-size: 12px; font-weight: 600')}>
          Conversation memory · {memory.length} turn{memory.length === 1 ? '' : 's'}
        </div>
        {memory.slice(-3).map((t, i) => (
          <div key={i} style={sx(`margin-top: 6px; font-size: 11px; color: ${ink(85)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>
            Q: {t.q}
          </div>
        ))}
      </div>
      <div style={sx(fit(pop(at('route')) + ` top: ${ICON.router + 54}px;`))}>
        <div style={sx('font-size: 12px; font-weight: 600')}>LLM router · {route?.ms ?? '…'} ms</div>
        {route && (
          <>
            <div style={sx('margin-top: 8px; display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600')}>
              <span style={sx(DOT(route.route === 'cafe' ? 'var(--jade)' : 'var(--warn)'))} />
              {ROUTE_TEXT[route.route] ?? route.route}
            </div>
            <div style={sx(`margin-top: 4px; font-size: 11px; color: ${ink(80)}`)}>{route.reason}</div>
            {(route.search_queries ?? (route.search_query ? [route.search_query] : [])).map((t: string, i: number) => (
              <div key={i} style={sx(`margin-top: 6px; ${MONO} font-size: 11px`)}>
                search {i + 1}: "{t}"
              </div>
            ))}
          </>
        )}
      </div>
      <div style={sx(fit(pop(at('embed')) + ` top: ${ICON.embed + 54}px;`))}>
        <div style={sx('font-size: 12px; font-weight: 600')}>Embedder · {start?.embed_model ?? 'gemini-embedding-2'}</div>
        {(queries.length ? queries : [q]).map((t, i) => (
          <div key={i} style={sx(`margin-top: 6px; ${MONO} font-size: 11px; color: ${ink(88)}`)}>
            {queries.length > 1 ? `${i + 1}. ` : ''}"{t}"
          </div>
        ))}
        <div style={sx(`margin-top: 4px; ${MONO} font-size: 11px; color: ${ink(88)}`)}>
          {emb ? `${emb.dims}-d [${emb.preview.map((v: number) => v.toFixed(3)).join(', ')}, …] · ${emb.ms} ms` : 'embedding…'}
        </div>
      </div>
      <div style={sx(fit(pop(at('llm')) + ` top: ${ICON.llm + 54}px;`))}>
        <div style={sx('font-size: 12px; font-weight: 600')}>LLM · Groq {llmModel.replace('openai/', '')}</div>
        <div style={sx(`margin-top: 6px; font-size: 12px; color: ${ink(88)}`)}>
          {prompt?.messages?.length ?? 2} messages: system rules{memory.length ? `, ${memory.length} earlier turns` : ''}, {searched ? `${n} chunk${n === 1 ? '' : 's'} + question` : 'question (no documents)'}
        </div>
        <div style={sx(`margin-top: 4px; font-size: 11px; color: ${ink(75)}`)}>{answer ? `Answer generated in ${answer.ms} ms` : 'Generating…'}</div>
      </div>

      {/* Qdrant Store: every stored chunk, scanned, then ranked */}
      <section aria-label="Qdrant Store window" style={sx(fit(`position: absolute; left: 150px; top: 96px; width: 560px; height: 528px; ${WIN} transition: opacity .5s, transform .5s; z-index: 4; ${qWin}`))}>
        <div style={sx(WIN_BAR)}>
          <WinDots />
          <span style={sx('margin-left: 8px')}>Qdrant Store · {store.collection}</span>
          {hitsEv && <span style={sx(`margin-left: auto; font-weight: 400; color: ${ink(70)}`)}>{hitsEv.ms} ms</span>}
        </div>
        <div style={sx('padding: 12px 16px 0; display: flex; flex-direction: column; gap: 8px')}>
          <div style={sx('height: 30px; display: flex; align-items: center; gap: 8px; font-size: 12px')}>
            <span style={sx(PILL)}>{N} points</span>
            <span style={sx(PILL)}>
              {store.dims}-d · {store.distance}
            </span>
            <span style={sx(PILL)}>cutoff ≥ {cutoff.min_score}</span>
          </div>
          <div style={sx(`height: 16px; font-size: 12px; color: ${ink(88)}`)}>
            {at('scan') ? `Comparing the query vector with all ${N} chunks…` : n ? `${candidates.length} best shown with scores · ${n} used (green)` : `${candidates.length} best shown · none passed the cutoff`}
            {run.source === 'demo' ? ' · example scores' : ''}
          </div>
        </div>
        <div style={sx(fit(`position: absolute; left: 16px; top: ${LIST_TOP - 96}px; width: 528px; height: ${VISIBLE * ROW}px; overflow: hidden; border-radius: 10px; background: ${glass(30)}`))}>
          <div style={sx(`transform: translateY(-${listShift}px); transition: transform ${at('scan') ? 2.4 : 0.5}s cubic-bezier(.45,0,.3,1) ${at('scan') ? 0.3 : 0}s`)}>
            {list.map((p) => {
              if (!p) return null;
              const c = ranked ? candKey.get(chunkKey(p.source, p.chunk_index)) : undefined;
              const used = !!c?.used;
              const a = used ? agentOf(p.source) : -1;
              const clicked = used && reached('pick');
              return (
                <div
                  key={p.id}
                  style={sx(`height: ${ROW}px; padding: 0 10px; display: flex; align-items: center; gap: 8px; font-size: 12px; border-bottom: 1px solid ${ink(7)}; transition: background .4s, opacity .4s; ${used ? `background: color-mix(in srgb, var(--jade) ${clicked ? 26 : 16}%, transparent);` : ''} ${ranked && !c ? 'opacity: 0.45;' : ''}`)}
                >
                  <span style={sx(`${MONO} width: 26px; flex: none; color: ${ink(55)}`)}>#{p.id}</span>
                  <span style={sx(`${MONO} width: 128px; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>{p.source}</span>
                  <span style={sx('flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{p.section}</span>
                  {c && <span style={sx(`${MONO} font-size: 11px; ${used ? 'font-weight: 600;' : `color: ${ink(60)};`}`)}>{c.score.toFixed(3)}</span>}
                  {c && (
                    <span
                      style={sx(`width: 62px; flex: none; text-align: center; padding: 1px 0; border-radius: 999px; font-size: 10px; font-weight: 700; ${used ? `background: ${a >= 0 ? colorOf(readers[a].id) : 'var(--jade)'}; color: #FFFFFF;` : `color: ${ink(55)}; border: 1px solid ${ink(20)};`}`)}
                    >
                      {used ? (clicked && a >= 0 ? `Reader ${readers[a].id}` : 'used') : 'below'}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div style={sx(fit(`position: absolute; left: 16px; top: ${LIST_TOP - 96 + VISIBLE * ROW + 10}px; width: 528px`))}>
          <div style={sx('font-size: 12px; font-weight: 600')}>
            Context basket{' '}
            <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>{reached('llm') && n ? '· sent to the LLM' : reached('collect') ? `· ${n} of ${n} chunks` : n ? '· empty' : '· nothing will be added'}</span>
          </div>
          <div style={sx(`margin-top: 8px; display: grid; grid-template-columns: repeat(${slots}, minmax(0, 1fr)); gap: 10px`)}>
            {Array.from({ length: slots }, (_, i) => {
              const h = hits[i];
              const full = h && reached('collect');
              const a = h ? agentOf(h.source) : 0;
              return (
                <div
                  key={i}
                  style={sx(`height: 58px; padding: 8px 10px; border-radius: 12px; font-size: 11px; line-height: 1.45; overflow: hidden; transition: background .4s, border-color .4s; ${full ? `background:var(--tint);border:1px solid ${a >= 0 ? colorOf(readers[a].id) : 'var(--jade)'};` : `background:${glass(42)};border:1px dashed ${ink(30)};${h ? '' : 'opacity:0.5;'}`}`)}
                >
                  <div style={sx('font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{full ? h.source : `Slot ${i + 1}`}</div>
                  <div style={sx(`color: ${ink(88)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>{full ? `${h.section} · L${h.from}–${h.to}` : h ? `waiting for Reader ${readers[a]?.id ?? ''}` : 'unused'}</div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* One window per opened document */}
      {docs.map((d, i) => {
        const mine = hits.filter((h) => h.source === d);
        const h0 = mine[0];
        const total = h0.lines.length || 1;
        const bottom = Math.max(0, total - docRows);
        const sectionOffset = Math.max(0, Math.min(h0.from - 3, bottom));
        const offset = at('read') ? bottom : reached('copy') ? sectionOffset : 0;
        const ms = at('read') ? readMs(h0) : 900;
        const viewH = winH - 56;
        const rd = readers[i];
        const open = reached('open') && !reached('llm') ? SHOWN : reached('llm') ? 'transform:none;opacity:0.3;' : HIDDEN;
        const copied = reached('copy');
        const selected = (j: number) => copied && mine.some((h) => j + 1 >= h.from && j + 1 <= h.to);
        const delay = at('open') ? i * 0.4 : 0;
        return (
          <section
            key={d}
            aria-label={d}
            style={sx(fit(`position: absolute; left: 734px; top: ${winTop(i)}px; width: 682px; height: ${winH}px; ${WIN.replace('border-radius: 18px', 'border-radius: 16px')} transition: opacity .5s ease ${delay}s, transform .5s ease ${delay}s; z-index: 4; ${open}`))}
          >
            <div style={sx(`height: 34px; padding: 0 8px 0 14px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid ${ink(13)}; font-size: 12px`)}>
              <span style={sx(DOT(colorOf(rd.id)))} />
              <span style={sx(`${MONO} font-weight: 500`)}>{d}</span>
              <span style={sx(`font-size: 11px; color: ${ink(70)}; flex: none`)}>Reader {rd.id}</span>
              <span style={sx(`color: ${ink(70)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>
                {total} lines · {at('read') ? 'reading the whole document…' : `section${mine.length > 1 ? 's' : ''} ${mine.map((h) => h.section).join(', ')}`}
              </span>
              <span
                aria-hidden="true"
                style={sx(`margin-left: auto; flex: none; height: 24px; padding: 0 12px; display: grid; place-items: center; border-radius: 999px; font-size: 11px; font-weight: 600; transition: background .3s, color .3s; ${copied ? 'background: var(--ink); color: var(--paper);' : `background: ${glass(60)}; border: 1px solid ${ink(16)};`}`)}
              >
                {copied ? `Copied ${mine.map((h) => `L${h.from}–${h.to}`).join(', ')} ✓` : 'Copy'}
              </span>
            </div>
            <div style={sx(fit(`position: absolute; left: 0; top: 42px; width: 666px; height: ${viewH}px; overflow: hidden`))}>
              <div style={sx(`transform: translateY(-${offset * 20}px); transition: transform ${ms}ms cubic-bezier(.45,0,.3,1) ${at('read') ? 0.3 + i * 0.2 : 0}s`)}>
                {h0.lines.map((text, j) => (
                  <div key={j} style={sx(`height: 20px; display: flex; align-items: center; gap: 12px; padding: 0 14px; ${MONO} font-size: 12px; transition: background .4s; ${selected(j) ? 'background:var(--hl);' : ''}`)}>
                    <span style={sx(`width: 20px; flex: none; text-align: right; color: ${ink(55)}`)}>{j + 1}</span>
                    <span style={sx('white-space: pre; overflow: hidden; text-overflow: ellipsis')}>{text || ' '}</span>
                  </div>
                ))}
              </div>
            </div>
            <div aria-hidden="true" style={sx(fit(`position: absolute; right: 6px; top: 42px; width: 4px; height: ${viewH}px; border-radius: 2px; background: ${glass(64)}`))}>
              <div
                style={sx(fit(`position: absolute; left: 0; width: 4px; border-radius: 2px; background: ${ink(45)}; height: ${Math.min(viewH, Math.round((viewH * docRows) / total))}px; top: ${Math.round((offset / total) * viewH)}px; transition: top ${ms}ms cubic-bezier(.45,0,.3,1) ${at('read') ? 0.3 + i * 0.2 : 0}s`))}
              />
            </div>
          </section>
        );
      })}

      {/* Receipt-style answer */}
      <div
        style={sx(fit(`position: absolute; left: 150px; top: 418px; width: 560px; z-index: 8; filter: drop-shadow(0 8px 16px rgba(10,30,22,0.22)); transition: clip-path 1.3s cubic-bezier(.3,0,.2,1), transform 1.3s cubic-bezier(.3,0,.2,1), opacity .3s; ${at('answer') ? 'clip-path:inset(0 -30px -30px -30px);transform:none;opacity:1;' : 'clip-path:inset(0 -30px 100% -30px);transform:translateY(-18px);opacity:0;pointer-events:none;'}`))}
      >
        <section
          aria-label="Answer receipt"
          style={sx(`padding: 16px 22px 30px; background: #FBF8EF; color: #1D2420; ${MONO} font-size: 12px; line-height: 1.45; -webkit-mask: conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 16px 100%; mask: conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% / 16px 100%`)}
        >
          <div style={sx('display: flex; align-items: baseline; justify-content: space-between')}>
            <span style={sx("font-family: 'Young Serif', Georgia, serif; font-size: 18px")}>The Wandering Kettle</span>
            <span style={sx('color: #5A645E')}>answer #{ticket}</span>
          </div>
          <div style={sx('margin-top: 2px; color: #5A645E; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>Q: {q}</div>
          <div style={sx('margin: 8px 0 2px; border-top: 1px dashed #9AA39C')} />
          <div className="wk-scroll" style={sx('max-height: 262px; overflow-y: auto')}>
            {rows.map((r, i) => (
              <div key={i} style={sx('display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 1px 12px; padding: 7px 0')}>
                {r.title ? <span style={sx("font-family: 'Schibsted Grotesk', system-ui, sans-serif; font-size: 14px; font-weight: 600")}>{r.title}</span> : <span />}
                <span style={sx('white-space: nowrap')}>{r.price}</span>
                {r.text && <span style={sx("grid-column: 1 / -1; font-family: 'Schibsted Grotesk', system-ui, sans-serif; font-size: 13px; color: #3A443E")}>{r.text}</span>}
                {r.cites.map((f) => {
                  const h = hitFor(f, `${r.title} ${r.text}`, hits);
                  return (
                    <span key={f} style={sx('grid-column: 1 / -1; font-size: 11px; color: #2F6B57')}>
                      ↳ {f}
                      {h ? ` L${h.from}–${h.to}` : ''}
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <div style={sx('margin: 4px 0 8px; border-top: 1px dashed #9AA39C')} />
          <div style={sx('display: flex; justify-content: space-between; color: #5A645E')}>
            <span>
              {llmModel.replace('openai/', '')} via Groq · {searched ? `${n} chunk${n === 1 ? '' : 's'}` : `routed: ${route?.route ?? '?'}`}
            </span>
            <span>
              {sources.size} source{sources.size === 1 ? '' : 's'}
            </span>
          </div>
        </section>
      </div>

      <AskBar
        label="Ask the café"
        shown={idle ? '' : at('ask') ? typedQ : q}
        enabled={askEnabled}
        placeholder={askEnabled ? 'Ask the café anything, e.g. Can I bring my dog?' : 'Connecting to the backend…'}
        onAsk={(nq) => ask(nq)}
        style={idle || at('ask') || at('answer') ? '' : DIM}
      />
      <Legend
        items={[
          ['Coordinator', C.purple],
          ...(searchers.length ? [[`${searchers.length} search agent${searchers.length === 1 ? '' : 's'}`, searchers.map((a) => colorOf(a.id))] as [string, string[]]] : []),
          ...(docs.length ? [[`${docs.length} reader${docs.length === 1 ? '' : 's'}`, readers.slice(0, MAX_DOCS).map((a) => colorOf(a.id))] as [string, string[]]] : []),
          ...(!idle && route && route.route !== 'cafe' ? [['no agents needed', ink(30)] as [string, string]] : []),
        ]}
      />

      {tk && !idle && (
        <div aria-hidden="true" style={sx(fit(`position: absolute; left: ${tk[0]}px; top: ${tk[1]}px; transition: left 1.1s cubic-bezier(.55,0,.8,.2) .15s, top 1.1s cubic-bezier(.2,.8,.45,1) .15s; pointer-events: none; z-index: 25; display: flex; align-items: center; gap: 6px`))}>
          <span style={sx('width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--jade); border: 2px solid #FFFFFF; box-shadow: 0 0 0 5px color-mix(in srgb,var(--jade) 22%,transparent)')}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="#FFFFFF">
              <path d="M20 3C9.5 3.5 3.5 9 4 17.5c.1 1 .4 2 .8 2.9C6.3 15 10 11.4 15 9.2c-4.2 2.8-7 6.6-8.3 11.6C15.4 21.4 20.6 13.6 20 3z" />
            </svg>
          </span>
          <span style={sx(`margin-top: -12px; padding: 2px 7px; border-radius: 6px; ${MONO} font-size: 11px; font-weight: 500; white-space: nowrap; background: var(--paper); color: var(--ink); border: 1px solid color-mix(in srgb,var(--jade) 60%,transparent)`)}>{tk[2]}</span>
        </div>
      )}
      <Cursors cursors={cursors} pulse={pulse} />

      {panel === 'store' && <StoreBrowser store={store} usedKeys={usedKeys} onClose={() => setPanel(null)} />}
      {panel === 'history' && <HistoryPanel runs={history.runs} onReplay={(hq, events) => ask(hq, events)} onClose={() => setPanel(null)} />}
    </>
  );
}

export function WinDots() {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <span key={i} style={sx(`width: 10px; height: 10px; border-radius: 5px; background: ${ink(22)}`)} />
      ))}
    </>
  );
}
