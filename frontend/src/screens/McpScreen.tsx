import { useState } from 'react';
import { AppIcon, AskBar, Cursors, Header, Legend, Ribbon, type CursorSpec } from '../components/Chrome';
import { useRun, type Ev } from '../lib/api';
import { mcpDemo } from '../fixtures';
import { sectionOf } from '../lib/docs';
import { STEP_MS, usePulse, useStepper } from '../lib/player';
import { IDLE_CAPTION, linkQuestion, liveFor, statusFor, type ScreenProps } from '../lib/screen';
import { sx } from '../lib/sx';
import { fit } from '../lib/geo';
import { C, DOT, glass, glow, ink, MONO, WIN, WIN_BAR } from '../lib/theme';
import { WinDots } from './RagFlow';

const NAMES = ['Spawn', 'initialize', 'tools/list', 'list_sources', 'Files', 'search_cafe', 'Hits', 'get_document', 'Read', 'Path guard', 'Summary'];
const TOOL_X = [750, 970, 1190];
const TOOL_COLORS: Record<string, string> = { search_cafe: C.blue, list_sources: C.brown, get_document: C.black };

const parse = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
/** The text a tools/call result carries (content[0].text). */
const resultText = (m?: Ev): string | null => (m && m.dir === 'res' ? (parse(m.body)?.content?.[0]?.text ?? null) : null);
const reqParams = (m?: Ev) => (m ? (parse(m.body)?.params ?? {}) : {});

function preview(m: Ev): string {
  if (m.dir === 'sys') return m.body;
  if (m.dir === 'req') {
    const b = parse(m.body);
    return b?.method === 'tools/call' ? JSON.stringify(b.params) : m.body;
  }
  const b = parse(m.body);
  const text = b?.content?.[0]?.text;
  if (typeof text === 'string') return text.replace(/\s+/g, ' ').slice(0, 180);
  return m.body.slice(0, 180);
}

export default function McpScreen({ theme, setTheme, backend }: ScreenProps) {
  const [query, setQuery] = useState<string | null>(() => linkQuestion());
  const [loop, setLoop] = useState(() => (linkQuestion() ? 1 : 0));
  const idle = query === null;
  const { live, blocker } = liveFor('mcp', backend);
  const run = useRun('mcp', query, live, mcpDemo, loop);
  const rpcs = run.events.filter((e) => e.type === 'rpc');
  // The version the server agreed in its initialize reply (the server supports several).
  const protocol = (() => {
    const init = rpcs.find((m) => m.dir === 'res' && m.method === 'initialize');
    try {
      return init ? (JSON.parse(String(init.body)).protocolVersion as string) : null;
    } catch {
      return null;
    }
  })();

  const step = useStepper({
    count: 11,
    ready: (s) => !idle && (s === 0 || (s <= 9 ? rpcs.some((m) => m.at >= s) : run.status === 'done')),
    finished: run.status === 'done',
    dwell: (s) => (s === 10 ? STEP_MS * 2 : STEP_MS),
    onEnd: () => {}, // stay on the summary until the next query
    resetKey: `${run.source}|${run.question}|${loop}`,
  });
  const pulse = usePulse(`${loop}-${step}-${run.question}`);
  const status = statusFor(run, live, blocker);

  // What the session produced so far.
  const byId = (id: number, dir: string) => rpcs.find((m) => m.id === id && m.dir === dir);
  const reqOf = (tool: string, at: number) => rpcs.find((m) => m.dir === 'req' && m.at === at && reqParams(m).name === tool);
  const toolsList = parse(rpcs.find((m) => m.at === 2 && m.dir === 'res')?.body ?? '')?.tools ?? [];
  const files: { filename: string; characters: number }[] = parse(resultText(rpcs.find((m) => m.at === 4)) ?? '') ?? [];
  const searchReq = reqOf('search_cafe', 5);
  const searchRes = searchReq ? (byId(searchReq.id, 'res') ?? byId(searchReq.id, 'err')) : undefined;
  const searchErr = searchRes?.dir === 'err' ? parse(searchRes.body) : null;
  const searchHits: { score: number; source: string; chunk_index: number; content: string }[] = parse(resultText(searchRes) ?? '') ?? [];
  const docReq = reqOf('get_document', 7);
  const docName: string = reqParams(docReq).arguments?.filename ?? 'document';
  const docRes = docReq ? (byId(docReq.id, 'res') ?? byId(docReq.id, 'err')) : undefined;
  const docLines = (resultText(docRes) ?? '').replace(/\n$/, '').split('\n');
  const badReq = reqOf('get_document', 9);
  const badName: string = reqParams(badReq).arguments?.filename ?? '../secrets.txt';
  const badErr = badReq ? parse(byId(badReq.id, 'err')?.body ?? '') : null;
  const q: string = reqParams(searchReq).arguments?.query ?? query ?? '';

  const visible = rpcs.filter((m) => m.at <= step);
  const shown = visible.slice(-6);
  let lastReq = -1;
  shown.forEach((m, i) => {
    if (m.dir === 'req') lastReq = i;
  });
  const cardY = (i: number) => 96 + 36 + 16 + i * 102 + 20;
  const chips: Record<string, [string, string]> = {
    sys: ['server log', 'background:var(--tint);'],
    req: ['→ request', `background:${C.purple};color:#FFFFFF;`],
    res: ['← result', 'background:var(--jade);color:#FFFFFF;'],
    err: ['← error', 'background:var(--red2);color:#FFFFFF;'],
  };
  const labelOf = (m: Ev) => {
    if (m.dir !== 'res') return m.method;
    const r = rpcs.find((x) => x.id === m.id && x.dir === 'req');
    return r ? String(r.method).replace('tools/call · ', '') : m.method;
  };

  const counts = { req: rpcs.filter((m) => m.dir === 'req').length, res: rpcs.filter((m) => m.dir === 'res').length, err: rpcs.filter((m) => m.dir === 'err').length };
  const captions = [
    'Client spawns the MCP server over stdio (part-b)',
    'initialize: server replies with its name and protocol',
    `tools/list: server advertises ${toolsList.length || 3} tools`,
    'tools/call list_sources: Agent 2 scans the documents folder',
    `Result: ${files.length} files with character counts`,
    `tools/call search_cafe "${q}": Agent 1 embeds the query`,
    searchErr ? `search_cafe failed: ${searchErr.message}` : `Agent 1 searches Qdrant: ${searchHits.length} chunks returned`,
    `tools/call get_document: Agent 3 opens ${docName}`,
    `Agent 3 reads the whole file (${docLines.length} lines) and returns it`,
    `get_document("${badName}"): the path guard blocks it`,
    `Session done: ${counts.req} requests, ${counts.res} results, ${counts.err} error${counts.err === 1 ? '' : 's'}`,
  ];

  const clientPos: [number, number, string] = step === 0 ? [70, 140, 'spawning server'] : step === 10 ? [900, 832, 'session complete'] : [560, cardY(Math.max(lastReq, 0)), step === 9 ? 'trying a bad path' : 'sending request'];
  const hide = (i: number): [number, number, number, string] => [TOOL_X[i] + 90, 254, 0, 'done'];
  const a1 = step < 5 ? [TOOL_X[0] + 90, 254, 0, 'launching'] : step === 5 ? [70, 260, 1, `embedding "${q}"`] : step === 6 ? [70, 380, 1, searchErr ? 'embedding failed' : 'searching Qdrant'] : hide(0);
  const a2 = step < 3 ? [TOOL_X[1] + 90, 254, 0, 'launching'] : step === 3 ? [70, 500, 1, 'scanning documents/'] : step === 4 ? [960, 560, 1, 'counting characters'] : hide(1);
  const a3 = step < 7 ? [TOOL_X[2] + 90, 254, 0, 'launching'] : step === 7 ? [70, 500, 1, `opening ${docName}`] : step === 8 ? [1120, 600, 1, `reading ${docLines.length} lines`] : hide(2);
  const agent = (p: (string | number)[], color: string, name: string, z: number): CursorSpec => ({ x: +p[0], y: +p[1], op: +p[2], color, label: `${name} · ${p[3]}`, delay: 0.2, z });
  const cursors: CursorSpec[] = [
    { x: clientPos[0], y: clientPos[1], op: 1, color: C.purple, label: `Client · ${clientPos[2]}`, delay: 0, z: 30 },
    agent(a1, C.blue, 'Agent 1', 29),
    agent(a2, C.brown, 'Agent 2', 28),
    agent(a3, C.black, 'Agent 3', 27),
  ];

  const toolDefs = [
    { name: 'search_cafe', params: 'query*, top_k = 3', active: step === 5 || step === 6 },
    { name: 'list_sources', params: 'no arguments', active: step === 3 || step === 4 },
    { name: 'get_document', params: 'filename*', active: step === 7 || step === 8 },
  ];
  const describe = (name: string) => (toolsList.find((t: { name: string }) => t.name === name)?.description as string | undefined) ?? '';

  let ws = { title: 'Agent workspace', color: ink(40), view: 'idle' };
  if (step === 3 || step === 4) ws = { title: 'Agent 2 · list_sources · data/documents', color: C.brown, view: 'files' };
  if (step === 5 || step === 6) ws = { title: 'Agent 1 · search_cafe · collection cafe_chunked', color: C.blue, view: 'search' };
  if (step === 7 || step === 8) ws = { title: `Agent 3 · get_document · ${docName} (${docLines.length} lines)`, color: C.black, view: 'doc' };
  if (step === 9) ws = { title: 'Path guard', color: 'var(--red)', view: 'blocked' };
  if (step === 10) ws = { title: 'Session summary', color: C.purple, view: 'summary' };

  const summary: [string | number, string][] = [
    [counts.req, 'requests sent'],
    [counts.res, 'results returned'],
    [counts.err, counts.err === 1 ? 'error (path guard)' : 'errors (incl. path guard)'],
    [toolsList.length, 'tools advertised'],
    [3, 'agents launched'],
    [files.length, 'documents listed'],
  ];

  return (
    <>
      <Header tab="mcp" stepNo={idle ? 0 : step + 1} stepTotal={11} caption={idle ? IDLE_CAPTION : captions[step]} theme={theme} setTheme={setTheme} status={status} />
      <Ribbon names={NAMES} step={step} />

      <AppIcon kind="client" name="MCP Client" top={110} ring={step === 0 ? glow(C.purple) : ''} />
      <AppIcon kind="embed" name="Embedder" top={230} ring={step === 5 ? glow(C.blue) : ''} />
      <AppIcon kind="qdrant" name="Qdrant Store" top={350} ring={step === 6 ? glow(C.blue) : ''} />
      <AppIcon kind="docs" name="Documents" top={470} ring={step === 3 ? glow(C.brown) : step === 7 ? glow('var(--ink)') : ''} />

      <section aria-label="JSON-RPC stream" style={sx(fit(`position: absolute; left: 150px; top: 96px; width: 560px; height: 690px; ${WIN} z-index: 4`))}>
        <div style={sx(WIN_BAR)}>
          <WinDots />
          <span style={sx('margin-left: 8px')}>stdio · JSON-RPC 2.0</span>
          <span style={sx(`margin-left: auto; font-weight: 400; color: ${ink(70)}`)}>{visible.length} messages</span>
        </div>
        <div style={sx('padding: 16px; display: flex; flex-direction: column; gap: 10px')}>
          {shown.map((m, i) => (
            <div key={`${m.id}-${m.dir}-${m.at}`} style={sx(`height: 92px; padding: 10px 12px; border-radius: 12px; background: ${glass(44)}; display: flex; flex-direction: column; gap: 6px; ${i === shown.length - 1 ? `box-shadow: 0 0 0 2px ${ink(55)};` : ''}`)}>
              <div style={sx('display: flex; align-items: center; gap: 8px; font-size: 12px')}>
                <span style={sx(`padding: 2px 8px; border-radius: 999px; font-weight: 600; ${chips[m.dir][1]}`)}>{chips[m.dir][0]}</span>
                <span style={sx(`${MONO} font-weight: 500`)}>{labelOf(m)}</span>
                <span style={sx(`margin-left: auto; color: ${ink(70)}`)}>{m.id != null ? `id ${m.id}` : ''}</span>
              </div>
              <div style={sx(`${MONO} font-size: 11px; line-height: 1.5; color: ${ink(88)}; white-space: pre-wrap; word-break: break-all; overflow: hidden; height: 50px`)}>{preview(m)}</div>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="MCP server" style={sx(fit(`position: absolute; left: 734px; top: 96px; width: 682px; height: 330px; ${WIN} z-index: 4`))}>
        <div style={sx(WIN_BAR)}>
          <span style={sx(`width: 10px; height: 10px; border-radius: 5px; background: ${step === 0 ? 'var(--warn)' : 'var(--ok)'}`)} />
          <span>wandering-kettle-mcp · v0.1.0</span>
          <span style={sx(`margin-left: auto; font-weight: 400; color: ${ink(88)}`)}>{step === 0 ? 'starting…' : 'running · waiting on stdin'}</span>
        </div>
        <div style={sx('padding: 12px 16px 0; display: flex; align-items: center; gap: 8px; font-size: 12px')}>
          <span style={sx(`padding: 5px 10px; border-radius: 999px; background: ${glass(64)}`)}>transport: stdio</span>
          <span style={sx(`padding: 5px 10px; border-radius: 999px; background: ${glass(64)}`)}>{protocol && step >= 1 ? `protocol ${protocol}` : 'protocol: negotiated at initialize'}</span>
          <span style={sx(`margin-left: auto; padding: 5px 10px; border-radius: 999px; transition: background .3s; ${step === 9 ? 'background:var(--red2);color:#FFFFFF;' : `background:${glass(64)};`}`)}>Path guard: listed files only</span>
        </div>
        {toolDefs.map((t, i) => {
          const n = rpcs.filter((m) => m.at <= step && m.dir === 'req' && reqParams(m).name === t.name).length;
          let style = step >= 2 ? 'opacity:1;transform:none;' : 'opacity:0;transform:translateY(12px);';
          if (t.active) style += glow(TOOL_COLORS[t.name]);
          if (i === 2 && step === 9) style += 'box-shadow: 0 0 0 3px rgba(217,68,43,0.95), 0 0 28px rgba(217,68,43,0.45);';
          return (
            <div key={t.name} style={sx(fit(`position: absolute; left: ${TOOL_X[i] - 734}px; top: 88px; width: 208px; height: 170px; padding: 12px; border-radius: 14px; background: ${glass(58)}; border: 1px solid ${ink(16)}; display: flex; flex-direction: column; gap: 6px; transition: opacity .5s ease ${step === 2 ? i * 0.35 : 0}s, transform .5s ease ${step === 2 ? i * 0.35 : 0}s, box-shadow .3s; ${style}`))}>
              <div style={sx('display: flex; align-items: center; gap: 6px')}>
                <span style={sx(DOT(TOOL_COLORS[t.name]))} />
                <span style={sx(`${MONO} font-size: 13px; font-weight: 500`)}>{t.name}</span>
              </div>
              <div style={sx(`font-size: 11px; line-height: 1.45; color: ${ink(88)}; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical`)}>{describe(t.name)}</div>
              <div style={sx(`${MONO} font-size: 11px; color: ${ink(88)}`)}>{t.params}</div>
              <div style={sx(`margin-top: auto; font-size: 11px; color: ${ink(70)}`)}>{n ? `called ${n} time${n === 1 ? '' : 's'}` : 'not called yet'}</div>
            </div>
          );
        })}
      </section>

      <section aria-label="Agent workspace" style={sx(fit(`position: absolute; left: 734px; top: 446px; width: 682px; height: 340px; ${WIN} z-index: 4`))}>
        <div style={sx(WIN_BAR)}>
          <span style={sx(DOT(ws.color))} />
          <span>{ws.title}</span>
        </div>
        {ws.view === 'idle' && <div style={sx(`padding: 110px 24px; text-align: center; font-size: 13px; color: ${ink(70)}`)}>Agents appear here when the client calls a tool</div>}
        {ws.view === 'files' && (
          <div style={sx('padding: 16px; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px')}>
            {(files.length ? files : Array.from({ length: 7 }, () => null)).map((f, i) => (
              <div key={i} style={sx(`height: 76px; padding: 10px; border-radius: 12px; background: ${glass(58)}; display: flex; flex-direction: column; gap: 6px`)}>
                <span style={sx(`${MONO} font-size: 11px`)}>{f?.filename ?? '…'}</span>
                <span style={sx(`font-size: 11px; color: ${ink(88)}`)}>{step >= 4 && f ? `${f.characters} characters` : 'scanning…'}</span>
              </div>
            ))}
          </div>
        )}
        {ws.view === 'search' && (
          <div style={sx('padding: 16px; display: flex; flex-direction: column; gap: 10px')}>
            <div style={sx(`font-size: 12px; color: ${ink(88)}`)}>
              {step === 5 ? `Embedding "${q}" with gemini-embedding-2 (768-d)…` : searchErr ? 'The tool call returned a JSON-RPC error:' : `Cosine top ${searchHits.length} from cafe_chunked${run.source === 'demo' ? ' (example scores)' : ''}`}
            </div>
            {step === 6 && searchErr && (
              <div style={sx('padding: 14px 16px; border-radius: 12px; background: rgba(217,68,43,0.14); border: 1px solid rgba(217,68,43,0.5); display: flex; flex-direction: column; gap: 6px')}>
                <span style={sx(`${MONO} font-size: 12px; font-weight: 500`)}>error {searchErr.code}</span>
                <span style={sx('font-size: 13px; line-height: 1.5')}>{searchErr.message}</span>
              </div>
            )}
            {!searchErr &&
              searchHits.map((h, i) => (
                <div key={i} style={sx(`height: 48px; padding: 0 14px; border-radius: 12px; display: flex; align-items: center; gap: 12px; background: ${glass(58)}; transition: opacity .4s ease ${i * 0.3}s; opacity: ${step === 6 ? 1 : 0}`)}>
                  <span style={sx(`${MONO} font-size: 12px; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>
                    {h.source} · chunk {h.chunk_index} · {sectionOf(h.content)}
                  </span>
                  <span style={sx(`${MONO} font-size: 12px`)}>{h.score.toFixed(2)}</span>
                </div>
              ))}
          </div>
        )}
        {ws.view === 'doc' && (
          <div style={sx(fit('position: absolute; left: 0; top: 44px; width: 666px; height: 280px; overflow: hidden'))}>
            <div style={sx(`transform: translateY(-${step === 8 ? Math.max(0, docLines.length - 14) * 20 : 0}px); transition: transform 2.2s cubic-bezier(.45,0,.2,1) .3s`)}>
              {docLines.map((text, j) => (
                <div key={j} style={sx(`height: 20px; display: flex; align-items: center; gap: 12px; padding: 0 14px; ${MONO} font-size: 12px`)}>
                  <span style={sx(`width: 20px; flex: none; text-align: right; color: ${ink(55)}`)}>{j + 1}</span>
                  <span style={sx('white-space: pre; overflow: hidden; text-overflow: ellipsis')}>{text || ' '}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {ws.view === 'blocked' && (
          <div style={sx('margin: 40px auto 0; width: 460px; padding: 20px 22px; border-radius: 16px; background: rgba(217,68,43,0.14); border: 1px solid rgba(217,68,43,0.5); display: flex; flex-direction: column; gap: 8px')}>
            <div style={sx('font-size: 16px; font-weight: 600')}>Request blocked by the path guard</div>
            <div style={sx(`${MONO} font-size: 12px`)}>
              get_document("{badName}") → {badErr ? `error ${badErr.code}: ${badErr.message}` : '…'}
            </div>
            <div style={sx(`font-size: 13px; line-height: 1.5; color: ${ink(88)}`)}>
              Filenames containing /, \ or .. are rejected before any file is touched, so a client cannot read outside data/documents. No agent is launched.
            </div>
          </div>
        )}
        {ws.view === 'summary' && (
          <div style={sx('padding: 20px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px')}>
            {summary.map(([v, label]) => (
              <div key={label} style={sx(`height: 104px; padding: 14px; border-radius: 14px; background: ${glass(58)}; display: flex; flex-direction: column; justify-content: space-between`)}>
                <span style={sx("font-family: 'Young Serif', Georgia, serif; font-size: 30px")}>{v}</span>
                <span style={sx(`font-size: 12px; color: ${ink(88)}`)}>{label}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <AskBar
        label="search_cafe query"
        shown={idle ? '' : q}
        enabled={live !== null}
        placeholder={live === null ? 'Connecting to the backend…' : 'Query for search_cafe, e.g. tea'}
        onAsk={(nq) => {
          setQuery(nq);
          setLoop((n) => n + 1);
        }}
        prefix={
          <span style={sx(`flex: none; display: flex; align-items: center; gap: 8px; font-size: 13px; padding-right: 12px; border-right: 1px solid ${ink(14)}`)}>
            <span style={sx(`width: 10px; height: 10px; border-radius: 5px; background: ${step === 0 ? 'var(--warn)' : 'var(--ok)'}`)} />
            <span style={sx(MONO)}>search_cafe</span>
          </span>
        }
      />
      <Legend items={[['Client', C.purple], ['Agent 1', C.blue], ['Agent 2', C.brown], ['Agent 3', C.black]]} />
      <Cursors cursors={idle ? [] : cursors} pulse={pulse} />
    </>
  );
}
