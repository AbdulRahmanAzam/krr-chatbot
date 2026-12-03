import { Md } from '../components/Md';
import { useState } from 'react';
import { AskBar, Cursors, Header, Legend, Ribbon, type CursorSpec } from '../components/Chrome';
import { useRun, type Ev } from '../lib/api';
import { citedFiles } from '../lib/answer';
import { REACT_DEMO_IDS, REACT_SCENARIOS, reactDemo } from '../fixtures';
import { STEP_MS, usePulse, useStepper, useTyped } from '../lib/player';
import { linkPick, linkQuestion, liveFor, statusFor, type ScreenProps } from '../lib/screen';
import { sx } from '../lib/sx';
import { fit } from '../lib/geo';
import { AGENTS, C, DOT, glass, glow, ink, MONO, WIN, WIN_BAR } from '../lib/theme';

const TOOLS = ['search_cafe', 'list_sources', 'get_document'];
const tileTop = (name: string) => 48 + Math.max(0, TOOLS.indexOf(name)) * 94;
const PHASES = ['think', 'act', 'observe', 'limit', 'answer'];

interface SearchHit {
  source: string;
  section: string;
  score: number;
}

const args = (s: string) => {
  try {
    return JSON.parse(s) as Record<string, string>;
  } catch {
    return {};
  }
};

/** A search_cafe result. Over MCP it is a JSON array of {score, source, chunk_index, content};
 *  runs saved before the MCP switch used "Result 1 [score=0.8400, source=faq.txt]:\n<chunk>". */
function parseSearch(result: string): SearchHit[] {
  try {
    const items = JSON.parse(result);
    if (Array.isArray(items))
      return items.map((it) => ({ score: Number(it.score), source: String(it.source), section: String(it.content ?? '').split('\n')[2]?.trim() ?? '' }));
  } catch {
    /* older text format below */
  }
  return result
    .split(/\n\n(?=Result \d+ \[)/)
    .map((part) => {
      const m = part.match(/^Result \d+ \[score=([\d.]+), source=([^\]]+)\]:\n([\s\S]*)$/);
      return m ? { score: parseFloat(m[1]), source: m[2], section: m[3].split('\n')[2]?.trim() ?? '' } : null;
    })
    .filter((h): h is SearchHit => !!h);
}
/** A list_sources result: JSON [{filename, characters}] over MCP, or "- faq.txt (1642 chars)" lines. */
const parseList = (result: string): { name: string; chars: number }[] => {
  try {
    const items = JSON.parse(result);
    if (Array.isArray(items)) return items.map((it) => ({ name: String(it.filename), chars: Number(it.characters) }));
  } catch {
    /* older text format below */
  }
  return [...result.matchAll(/^- (\S+) \((\d+) chars\)/gm)].map((m) => ({ name: m[1], chars: +m[2] }));
};
const isError = (r: Ev) => r.error === true || String(r.result).startsWith('Error');

function summarize(e: Ev): string {
  if (e.type === 'act') return e.calls.map((c: Ev) => `${c.name}(${c.args})`).join('\n');
  if (e.type === 'observe')
    return e.results
      .map((r: Ev) => {
        if (isError(r)) return `${r.name}: ${r.result}`;
        if (r.name === 'search_cafe') {
          const h = parseSearch(r.result);
          return `"${args(r.args).query}" → ${h.map((x) => `${x.source} ${x.score.toFixed(2)}`).join(', ') || 'no results'}`;
        }
        if (r.name === 'list_sources') return `${parseList(r.result).length} documents listed`;
        return `${args(r.args).filename}: ${r.result.split('\n').length} lines read`;
      })
      .join('\n');
  if (e.type === 'limit') return `Reached ${e.max} iterations: the agent must answer from what it has found`;
  return e.type === 'answer' ? e.text.replace(/\*\*|`|^#+\s*/gm, '') : e.text;
}

export default function ReactScreen({ theme, setTheme, backend }: ScreenProps) {
  const { live, blocker } = liveFor('react', backend);
  const playable = (i: number) => live === true || REACT_DEMO_IDS.includes(REACT_SCENARIOS[i].id);
  const [asked, setAsked] = useState<{ idx: number; custom?: string } | null>(() => linkPick(REACT_SCENARIOS.map((x) => x.q)));
  const [done, setDone] = useState<Set<number>>(new Set());
  const [loop, setLoop] = useState(() => (linkQuestion() ? 1 : 0));
  const idle = asked === null;
  const pick = asked ?? { idx: 0 };
  const ask = (p: { idx: number; custom?: string }) => {
    setAsked(p);
    setLoop((n) => n + 1);
  };

  const question = idle ? null : (pick.custom ?? REACT_SCENARIOS[pick.idx].q);
  const run = useRun('react', question, live, reactDemo, loop);
  const steps = run.events.filter((e) => PHASES.includes(e.type));

  // Finished: mark the scenario done and stay on the answer until the next question.
  const next = () => {
    if (!idle && pick.custom === undefined) setDone((d) => new Set(d).add(pick.idx));
  };

  const count = Math.max(1, steps.length);
  const step = useStepper({
    count: run.status === 'done' ? count : count + 1,
    ready: (s) => !idle && s < steps.length,
    finished: run.status === 'done',
    dwell: (s) => {
      const e = steps[s];
      if (!e) return STEP_MS;
      if (e.type === 'answer') return Math.max(STEP_MS * 1.5, e.text.length * 5 + 2200);
      if (e.type === 'think') return Math.min(5200, Math.max(STEP_MS, e.text.length * 18));
      return STEP_MS + 200;
    },
    onEnd: next,
    resetKey: `${run.source}|${run.question}|${loop}`,
  });
  const ev: Ev | undefined = steps[step];
  const answerText = ev?.type === 'answer' ? ev.text : '';
  const typed = useTyped(answerText, ev?.type === 'answer', 6, 30);
  const pulse = usePulse(`${loop}-${step}-${run.question}`);
  const status = statusFor(run, live, blocker);

  const it: number = ev?.it ?? 1;
  const chip: Record<string, [string, string]> = {
    think: ['Think', `background:${C.purple};color:#FFFFFF;`],
    act: ['Act · tool call', `background:${C.blue};color:#FFFFFF;`],
    observe: ['Observe · tool result', 'background:var(--jade);color:#FFFFFF;'],
    limit: ['Step limit', 'background:var(--warn);color:#FFFFFF;'],
    answer: ['Final answer', 'background:var(--ink);color:var(--paper);'],
  };
  const entries = steps.slice(0, step + 1);
  const shown = entries.slice(-6);
  const cardY = (i: number) => 96 + 36 + 16 + i * 106 + 24;

  // The act event the current step belongs to (an observe answers the act before it).
  const actIdx = (() => {
    for (let i = step; i >= 0; i--) if (steps[i]?.type === 'act') return i;
    return -1;
  })();
  const act = ev && (ev.type === 'act' || ev.type === 'observe') && actIdx >= 0 ? steps[actIdx] : undefined;
  const callsSoFar = steps.slice(0, step + 1).filter((e) => e.type === 'act').flatMap((e) => e.calls as Ev[]);

  const tools = TOOLS.map((name) => {
    const doneCalls = callsSoFar.filter((c) => c.name === name);
    const ci = ev?.type === 'act' ? (ev.calls as Ev[]).findIndex((c) => c.name === name) : -1;
    return { name, calls: doneCalls.length, last: doneCalls[doneCalls.length - 1]?.args ?? 'no calls yet', glow: ci >= 0 ? glow(AGENTS[Math.min(ci, 2)]) : '' };
  });

  // Workspace: what the latest act / observe / answer shows.
  type View = { kind: 'idle' } | { kind: 'loading'; calls: Ev[] } | { kind: 'search'; groups: { query: string; hits: SearchHit[] }[] } | { kind: 'files'; files: { name: string; chars: number }[]; found?: string }
    | { kind: 'doc'; name: string; lines: string[]; hl: number[][] } | { kind: 'answer' } | { kind: 'error'; text: string };
  let view: View = { kind: 'idle' };
  if (ev?.type === 'answer') view = { kind: 'answer' };
  else if (ev?.type === 'act') view = { kind: 'loading', calls: ev.calls };
  else {
    const obs = (() => {
      for (let i = step; i >= 0; i--) if (steps[i]?.type === 'observe') return steps[i];
      return undefined;
    })();
    if (obs) {
      const rs = obs.results as Ev[];
      const doc = [...rs].reverse().find((r) => r.name === 'get_document' && !isError(r));
      const searches = rs.filter((r) => r.name === 'search_cafe' && !isError(r));
      const list = rs.find((r) => r.name === 'list_sources');
      if (doc) view = { kind: 'doc', name: args(doc.args).filename, lines: doc.result.replace(/\n$/, '').split('\n'), hl: doc.hl ?? [] };
      else if (searches.length) view = { kind: 'search', groups: searches.map((r) => ({ query: args(r.args).query, hits: parseSearch(r.result) })) };
      else if (list) view = { kind: 'files', files: parseList(list.result), found: list.found };
      else if (rs.length) view = { kind: 'error', text: rs.map((r) => r.result).join('\n') };
    }
  }
  const wsTitle =
    view.kind === 'answer' ? 'Final answer' : view.kind === 'idle' ? 'Workspace' : view.kind === 'loading' ? `running ${view.calls.map((c) => c.name).join(' + ')}…`
      : view.kind === 'doc' ? `get_document · ${view.name}` : view.kind === 'files' ? 'list_sources · data/documents' : view.kind === 'search' ? 'search_cafe · results' : 'tool error';

  const agentPos: [number, number, string] = !ev
    ? [820, 200, 'waiting for the model']
    : ev.type === 'think' ? [820, cardY(shown.length - 1), `thinking · iteration ${ev.it}`]
      : ev.type === 'act' ? [1300, 96 + tileTop(ev.calls[0]?.name) + 30, `calling ${(ev.calls as Ev[]).map((c) => c.name).join(' + ')}`]
        : ev.type === 'observe' ? [1250, 500, 'reading the result'] : [1250, 520, 'writing the final answer'];
  // One worker per tool call of the current step (the backend runs them in parallel);
  // a step with one call shows one worker, a final answer shows none.
  const calls: Ev[] = act?.calls ?? [];
  const obs = ev?.type === 'observe' ? (ev.results as Ev[]) : [];
  const workers: CursorSpec[] = calls.slice(0, AGENTS.length).map((c, w) => {
    const base = { color: AGENTS[w], delay: ev?.type === 'act' ? 0.3 + w * 0.2 : 0.1, z: 29 - w };
    const pos = [1010, 540 + (w % 5) * 46];
    if (ev?.type === 'act') return { ...base, x: pos[0], y: pos[1], op: 1, label: `Worker ${w + 1} · running ${c.name}` };
    if (ev?.type === 'observe') return { ...base, x: pos[0], y: pos[1], op: 1, label: `Worker ${w + 1} · returned${obs[w]?.ms != null ? ` in ${obs[w].ms} ms` : ''}` };
    return { ...base, x: pos[0], y: pos[1], op: 0, label: `Worker ${w + 1} · done` };
  });
  const cursors: CursorSpec[] = [{ x: agentPos[0], y: agentPos[1], op: 1, color: C.purple, label: `ReAct agent · ${agentPos[2]}`, delay: 0, z: 30 }, ...workers];

  const captionOf: Record<string, string> = {
    think: `Iteration ${it}: the agent reasons about what it still needs`,
    act: `Iteration ${it}: the agent calls ${ev?.calls?.length ?? 1} tool${ev?.calls?.length === 1 ? '' : 's'} over MCP${ev?.calls?.length > 1 ? ', run in parallel' : ''}`,
    observe: `Iteration ${it}: tool results go back into the conversation`,
    limit: `Reached the ${ev?.max ?? 8}-iteration limit: no more tools, answer from the evidence so far`,
    answer: `No more tool calls: final answer after ${it} iteration${it === 1 ? '' : 's'}`,
  };
  const ribbonNames = steps.map((e) => (e.type === 'answer' ? 'Answer' : `${e.type[0].toUpperCase()}${e.type.slice(1)} ${e.it}`));
  if (run.status !== 'done') ribbonNames.push('…');
  const cites = citedFiles(answerText);
  const lastAnswer = steps.find((e) => e.type === 'answer');

  return (
    <>
      <Header
        tab="react"
        stepNo={idle ? 0 : Math.min(step + 1, steps.length || 1)}
        stepTotal={run.status === 'done' ? steps.length : Math.max(steps.length, 1)}
        caption={idle ? 'Pick a scenario or type your own question below to watch the agent work' : ev ? captionOf[ev.type] : 'The agent gets the tools from the MCP server (tools/list) and sends them with the question to Groq…'}
        theme={theme}
        setTheme={setTheme}
        status={status}
      />
      <Ribbon names={ribbonNames} step={step} />

      <section aria-label="Scenarios" style={sx(fit(`position: absolute; left: 24px; top: 96px; width: 400px; height: 416px; ${WIN} z-index: 4`))}>
        <div style={sx(`${WIN_BAR} justify-content: space-between`)}>
          <span>part-d · {REACT_SCENARIOS.length} scenarios</span>
          <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>{live ? 'all run live' : `${REACT_DEMO_IDS.join(', ')} have demo runs`}</span>
        </div>
        <div style={sx('padding: 12px; display: flex; flex-direction: column; gap: 8px')}>
          {REACT_SCENARIOS.map((r, i) => {
            const can = playable(i);
            const active = !idle && pick.custom === undefined && pick.idx === i;
            const st = active ? (run.status === 'done' && step === count - 1 ? 'shown' : 'running') : !can ? 'needs the live backend' : done.has(i) ? 'done' : 'click to run';
            return (
              <button
                key={r.id}
                className="wk-row"
                disabled={!can}
                onClick={() => ask({ idx: i })}
                title={r.q}
                style={sx(`height: 52px; padding: 0 12px; border-radius: 12px; border: 1px solid ${ink(13)}; color: var(--ink); text-align: left; display: flex; align-items: center; gap: 10px; transition: box-shadow .3s, background .3s; ${active ? `background:var(--tint);${glow(C.purple)}` : can ? `background:${glass(44)};` : `background:${glass(34)};opacity:0.6;cursor:default;`}`)}
              >
                <span style={sx(`${MONO} font-size: 12px; font-weight: 600; width: 24px; flex: none`)}>{r.id}</span>
                <span style={sx('flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px')}>
                  <span style={sx('font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{r.q}</span>
                  <span style={sx(`font-size: 11px; color: ${ink(70)}`)}>
                    {r.kind} · {st}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-label="ReAct loop" style={sx(fit(`position: absolute; left: 24px; top: 522px; width: 400px; height: 264px; padding: 16px; border-radius: 18px; background: ${glass(58)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(26px) saturate(150%); -webkit-backdrop-filter: blur(26px) saturate(150%); display: flex; flex-direction: column; gap: 14px; z-index: 4`))}>
        <div style={sx('display: flex; justify-content: space-between; font-size: 12px; font-weight: 600')}>
          <span>ReAct loop</span>
          <span style={sx(`font-weight: 400; color: ${ink(88)}`)}>Iteration {it} of max 8</span>
        </div>
        <div style={sx('display: flex; align-items: center; gap: 8px')}>
          {(['think', 'act', 'observe'] as const).map((p) => (
            <span key={p} style={sx(`flex: 1; height: 48px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; transition: background .3s, box-shadow .3s; ${ev?.type === p ? `background:${p === 'think' ? C.purple : p === 'act' ? C.blue : 'var(--jade)'};color:#FFFFFF;${glow(ink(40))}` : `background:${glass(44)};`}`)}>
              {p[0].toUpperCase() + p.slice(1)}
            </span>
          ))}
        </div>
        <div style={sx(`font-size: 12px; color: ${ink(88)}`)}>↺ repeats while the model keeps asking for tools</div>
        <div style={sx(`height: 44px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; transition: background .3s; ${ev?.type === 'answer' ? 'background:var(--ink);color:var(--paper);' : `background:${glass(42)};color:${ink(88)};border:1px dashed ${ink(30)};`}`)}>
          Final answer (no tool calls)
        </div>
        <div style={sx('display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 6px')}>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <span key={i} style={sx(`height: 8px; border-radius: 4px; transition: background .3s; background: ${i <= it ? C.purple : glass(68)}`)} />
          ))}
        </div>
      </section>

      <section aria-label="Agent trace" style={sx(fit(`position: absolute; left: 448px; top: 96px; width: 520px; height: 690px; ${WIN} z-index: 4`))}>
        <div style={sx(`${WIN_BAR} justify-content: space-between`)}>
          <span>Agent trace · messages</span>
          <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>{entries.length} entries</span>
        </div>
        <div style={sx('padding: 16px; display: flex; flex-direction: column; gap: 10px')}>
          {!entries.length && <div style={sx(`padding: 40px 8px; font-size: 13px; color: ${ink(70)}`)}>{run.status === 'streaming' ? 'Waiting for the first model reply…' : ''}</div>}
          {shown.map((e, i) => (
            <div key={entries.length - shown.length + i} style={sx(`height: 96px; padding: 10px 12px; border-radius: 12px; background: ${glass(44)}; display: flex; flex-direction: column; gap: 6px; ${i === shown.length - 1 ? `box-shadow: 0 0 0 2px ${ink(55)};` : ''}`)}>
              <div style={sx('display: flex; align-items: center; gap: 8px; font-size: 12px')}>
                <span style={sx(`padding: 2px 8px; border-radius: 999px; font-weight: 600; ${chip[e.type][1]}`)}>{chip[e.type][0]}</span>
                <span style={sx(`color: ${ink(70)}`)}>iteration {e.it}</span>
              </div>
              <div style={sx(`font-size: 12px; line-height: 1.5; color: ${ink(88)}; overflow: hidden; height: 54px; ${e.type === 'act' || e.type === 'observe' ? `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word;` : ''}`)}>
                {e.type === 'answer' ? `${e.text.slice(0, 150)}…` : summarize(e)}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Tool desk" style={sx(fit(`position: absolute; left: 992px; top: 96px; width: 424px; height: 330px; ${WIN} z-index: 4`))}>
        <div style={sx(`${WIN_BAR} justify-content: space-between`)}>
          <span>Tools · execute_tool()</span>
          <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>same 3 tools as the MCP server</span>
        </div>
        {tools.map((t) => (
          <div key={t.name} style={sx(fit(`position: absolute; left: 16px; top: ${tileTop(t.name)}px; width: 392px; height: 84px; padding: 10px 12px; border-radius: 12px; background: ${glass(44)}; border: 1px solid ${ink(16)}; display: flex; flex-direction: column; gap: 4px; transition: box-shadow .3s; ${t.glow}`))}>
            <div style={sx('display: flex; justify-content: space-between')}>
              <span style={sx(`${MONO} font-size: 13px; font-weight: 500`)}>{t.name}</span>
              <span style={sx(`font-size: 11px; color: ${ink(70)}`)}>{t.calls ? `called ${t.calls}×` : 'idle'}</span>
            </div>
            <span style={sx(`${MONO} font-size: 11px; color: ${ink(88)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>{t.last}</span>
          </div>
        ))}
      </section>

      <section aria-label="Workspace" style={sx(fit(`position: absolute; left: 992px; top: 446px; width: 424px; height: 340px; ${WIN} z-index: 4`))}>
        <div style={sx(WIN_BAR)}>{wsTitle}</div>
        {view.kind === 'idle' && <div style={sx(`padding: 120px 24px; text-align: center; font-size: 13px; color: ${ink(70)}`)}>Tool results appear here</div>}
        {view.kind === 'loading' && (
          <div style={sx('padding: 12px 14px; display: flex; flex-direction: column; gap: 8px')}>
            {view.calls.slice(0, AGENTS.length).map((c, i) => (
              <div key={i} style={sx(`padding: 10px 12px; border-radius: 10px; background: ${glass(58)}; display: flex; align-items: center; gap: 10px; ${MONO} font-size: 11px`)}>
                <span style={sx(DOT(AGENTS[i]))} />
                <span style={sx('flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>
                  {c.name}({c.args})
                </span>
                <span style={sx(`color: ${ink(70)}`)}>running…</span>
              </div>
            ))}
          </div>
        )}
        {view.kind === 'search' && (
          <div style={sx('padding: 12px 14px; display: flex; flex-direction: column; gap: 8px')}>
            {view.groups.slice(0, 3).map((g, gi) => (
              <div key={gi} style={sx('display: flex; flex-direction: column; gap: 6px')}>
                <span style={sx(`${MONO} font-size: 11px; color: ${ink(88)}`)}>query: {g.query}</span>
                {g.hits.slice(0, view.groups.length > 1 ? 2 : 4).map((h, i) => (
                  <div key={i} style={sx(`height: 38px; padding: 0 12px; border-radius: 10px; display: flex; align-items: center; gap: 10px; background: ${glass(58)}`)}>
                    <span style={sx(`${MONO} font-size: 11px; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>
                      {h.source} · {h.section}
                    </span>
                    <span style={sx(`${MONO} font-size: 11px`)}>{h.score.toFixed(2)}</span>
                  </div>
                ))}
              </div>
            ))}
            {run.source === 'demo' && <span style={sx(`font-size: 11px; color: ${ink(70)}`)}>Scores are examples</span>}
          </div>
        )}
        {view.kind === 'files' && (
          <div style={sx('padding: 12px 14px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px')}>
            {view.files.map((f) => (
              <div key={f.name} style={sx(`height: 54px; padding: 8px 10px; border-radius: 10px; background: ${glass(58)}; display: flex; flex-direction: column; gap: 4px; ${view.found === f.name ? glow(C.blue) : ''}`)}>
                <span style={sx(`${MONO} font-size: 11px`)}>{f.name}</span>
                <span style={sx(`font-size: 11px; color: ${ink(88)}`)}>{f.chars} characters</span>
              </div>
            ))}
          </div>
        )}
        {view.kind === 'doc' && (
          <div style={sx(fit('position: absolute; left: 0; top: 44px; width: 424px; height: 288px; overflow: hidden'))}>
            <div style={sx(`transform: translateY(-${Math.max(0, Math.min((view.hl[0]?.[0] ?? 1) - 3, view.lines.length - 16)) * 18}px); transition: transform 1.6s cubic-bezier(.45,0,.2,1) .3s`)}>
              {view.lines.map((text, j) => {
                const n = j + 1;
                const on = view.hl.some(([a, b]) => n >= a && n <= b);
                return (
                  <div key={j} style={sx(`height: 18px; display: flex; align-items: center; gap: 10px; padding: 0 12px; ${MONO} font-size: 11px; transition: background .4s; ${on ? 'background:var(--hl);' : ''}`)}>
                    <span style={sx(`width: 18px; flex: none; text-align: right; color: ${ink(55)}`)}>{n}</span>
                    <span style={sx('white-space: pre; overflow: hidden; text-overflow: ellipsis')}>{text || ' '}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {view.kind === 'error' && <div style={sx(`padding: 16px; ${MONO} font-size: 12px; white-space: pre-wrap; color: var(--red)`)}>{view.text}</div>}
        {view.kind === 'answer' && (
          <div style={sx('padding: 14px 16px; display: flex; flex-direction: column; gap: 10px')}>
            <div className={`wk-scroll ${typed.length < answerText.length ? 'wk-caret' : ''}`} style={sx('height: 236px; font-size: 13px; line-height: 1.55; overflow-y: auto')}>
              <Md text={typed} />
            </div>
            <div style={sx(`font-size: 11px; color: ${ink(88)}`)}>
              Answered in {lastAnswer?.it ?? it} iteration{(lastAnswer?.it ?? it) === 1 ? '' : 's'}
              {cites.length ? ` · cites ${cites.join(', ')}` : ' · no filename cited'}
            </div>
          </div>
        )}
      </section>

      <AskBar
        label="Ask the ReAct agent"
        shown={pick.custom ?? ''}
        enabled={live !== null}
        placeholder={live === null ? 'Connecting to the backend…' : 'Ask the agent anything about the café…'}
        onAsk={(q) => {
          ask({ idx: pick.idx, custom: q });
        }}
        prefix={<span style={sx(`${MONO} flex: none; font-size: 13px; padding-right: 12px; border-right: 1px solid ${ink(14)}`)}>$ part-d</span>}
      />
      <Legend items={[['ReAct agent', C.purple], ...(calls.length ? [[`${calls.length} worker${calls.length === 1 ? '' : 's'} (parallel)`, calls.slice(0, AGENTS.length).map((_, i) => AGENTS[i])] as [string, string[]]] : [])]} />
      <Cursors cursors={idle ? [] : cursors} pulse={pulse} />
    </>
  );
}
