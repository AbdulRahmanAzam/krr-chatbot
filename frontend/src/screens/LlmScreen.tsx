import { Md } from '../components/Md';
import { useState } from 'react';
import { AppIcon, AskBar, Cursors, Header, Legend, Ribbon, type CursorSpec } from '../components/Chrome';
import { first, useRun, type Ev } from '../lib/api';
import { ruleChecks, type Hit } from '../lib/answer';
import { LLM_DEMO_IDS, LLM_QUESTIONS, llmDemo, RAG_SYSTEM_PROMPT } from '../fixtures';
import { STEP_MS, usePulse, useStepper, useTyped } from '../lib/player';
import { linkPick, linkQuestion, liveFor, statusFor, type ScreenProps } from '../lib/screen';
import { sx } from '../lib/sx';
import { fit } from '../lib/geo';
import { AGENTS, C, DOT, glass, glow, ink, MONO, WIN, WIN_BAR } from '../lib/theme';

/**
 * Part C: the LLM decides whether to call the MCP tool `search_cafe`; the app invokes it
 * over MCP, a relevance cutoff drops weak chunks, the rest become the context, Groq
 * answers, and the answer is checked. Stages appear only when the backend reports them.
 */
type StageKey = 'pick' | 'system' | 'decide' | 'mcp' | 'cutoff' | 'fill' | 'send' | 'answer' | 'retry' | 'check';
const STAGE_NAME: Record<StageKey, string> = {
  pick: 'Question', system: 'Rules', decide: 'Tool decision', mcp: 'MCP call', cutoff: 'Cutoff', fill: 'Context',
  send: 'Send to Groq', answer: 'Answer', retry: 'Retry', check: 'Check',
};
const ICON = { decide: 110, mcp: 230, llm: 350 };
const rowY = (i: number) => 96 + 36 + 12 + i * 64 + 22;

type Dropped = { source: string; score: number; chunk_index?: number };
type Check = { rule: string; ok: boolean; note: string };

export default function LlmScreen({ theme, setTheme, backend }: ScreenProps) {
  const { live, blocker } = liveFor('llm', backend);
  const playable = (i: number) => live === true || LLM_DEMO_IDS.includes(LLM_QUESTIONS[i].id);
  const [asked, setAsked] = useState<{ idx: number; custom?: string } | null>(() => linkPick(LLM_QUESTIONS.map((x) => x.text)));
  const [done, setDone] = useState<Set<number>>(new Set());
  const [loop, setLoop] = useState(() => (linkQuestion() ? 1 : 0));
  const idle = asked === null;
  const pick = asked ?? { idx: 0 };
  const ask = (p: { idx: number; custom?: string }) => {
    setAsked(p);
    setLoop((n) => n + 1);
  };

  const question = idle ? null : (pick.custom ?? LLM_QUESTIONS[pick.idx].text);
  const run = useRun('llm', question, live, llmDemo, loop);
  const ev = run.events;
  const start = first(ev, 'start');
  const decision = first(ev, 'decision');
  const hitsEv = first(ev, 'hits');
  const hits: Hit[] = hitsEv?.hits ?? [];
  const dropped: Dropped[] = hitsEv?.dropped ?? [];
  const prompt = first(ev, 'prompt');
  const answers = ev.filter((e) => e.type === 'answer');
  const answer = answers[answers.length - 1];
  const retry = first(ev, 'retry');
  const checksEv = first(ev, 'checks');
  const system: string = first(ev, 'system')?.prompt ?? RAG_SYSTEM_PROMPT;
  const answerText: string = answer?.text ?? '';
  const tag = pick.custom ? 'Your question' : LLM_QUESTIONS[pick.idx].id;
  const usedTool: boolean = decision ? !!decision.tool : hits.length > 0;
  const calls: { name: string; query: string }[] = decision?.calls ?? [];
  const rpc = ev.filter((e) => e.type === 'rpc');
  const minRel = Number(start?.min_relevance ?? 0.62).toFixed(2);
  const maxGap = Number(start?.max_gap ?? 0.06).toFixed(2);

  // Stages, in the order the backend reported them.
  const stages: StageKey[] = ['pick'];
  if (start) stages.push('system');
  if (decision) stages.push('decide');
  if (usedTool && hitsEv) stages.push('mcp', 'cutoff', 'fill');
  if (usedTool && prompt) stages.push('send');
  if (answer) stages.push('answer');
  if (retry && answers.length > 1) stages.push('retry');
  if (checksEv || (answer && run.status === 'done')) stages.push('check');

  const next = () => {
    if (!idle && pick.custom === undefined) setDone((d) => new Set(d).add(pick.idx));
  };
  const step = useStepper({
    count: idle ? 1 : run.status === 'done' ? stages.length : stages.length + 1,
    ready: (s) => !idle && s < stages.length,
    finished: run.status === 'done',
    dwell: (s) => (stages[s] === 'answer' ? Math.max(STEP_MS, answerText.length * 5 + 1400) : stages[s] === 'check' ? STEP_MS * 1.6 : STEP_MS),
    onEnd: next,
    resetKey: `${run.source}|${run.question}|${loop}`,
  });
  const stage: StageKey = idle ? 'pick' : (stages[step] ?? 'pick');
  const at = (k: StageKey) => !idle && stage === k;
  const reached = (k: StageKey) => !idle && stages.indexOf(k) >= 0 && stages.indexOf(k) <= step;
  const typed = useTyped(answerText, reached('answer'), 6, 30);
  const pulse = usePulse(`${loop}-${step}-${run.question}`);
  const status = statusFor(run, live, blocker);

  const fallback = ruleChecks(answerText, hits);
  const checks: Check[] = checksEv?.checks ?? fallback.checks.map((c) => ({ rule: '', ok: c.ok, note: c.text }));
  const passed = checks.filter((c) => c.ok).length;
  const rules = system
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+\.\s/.test(l))
    .map((l) => l.replace(/^\d+\.\s*/, ''));
  const llm = (start?.llm_model ?? 'openai/gpt-oss-120b').replace('openai/', '');

  const captions: Record<StageKey, string> = {
    pick: `Coordinator takes ${tag}`,
    system: `The answer prompt carries ${rules.length} rules: context only, cite files, say what is missing`,
    decide: decision
      ? usedTool
        ? `${llm} decides to call search_cafe${calls.length > 1 ? ` ${calls.length}×` : ''} (${decision.ms} ms)`
        : `${llm} answers without the tool: not a café question (${decision.ms} ms)`
      : 'The LLM decides whether it needs the café documents',
    mcp: `The app sends tools/call search_cafe over MCP${calls.length > 1 ? `, ${calls.length} calls in parallel` : ''}; the server embeds the query and searches Qdrant`,
    cutoff: `Safeguard: ${hits.length} chunk${hits.length === 1 ? '' : 's'} kept, ${dropped.length} dropped (below ${minRel} or more than ${maxGap} under the best)`,
    fill: hits.length ? `${hits.length} chunk${hits.length === 1 ? '' : 's'} go into the context with their relevance` : 'Nothing passed the cutoff: the context stays empty',
    send: hits.length ? `Rules + context + question go to Groq (${prompt?.messages?.length ?? 2} messages)` : 'No context, so the refusal is returned without calling the LLM',
    answer: `${llm} answers${answer?.ms ? ` in ${(answer.ms / 1000).toFixed(1)} s` : ''}`,
    retry: `The check failed (${(retry?.problems ?? []).join('; ')}): asked once more with the problem spelled out`,
    check: `Answer check: ${passed}/${checks.length} passed`,
  };

  // Cursors: the coordinator, plus one search agent per MCP call while it runs.
  const qy = pick.custom ? 838 : rowY(pick.idx);
  const coord: Record<StageKey, [number, number, string]> = {
    pick: [pick.custom ? 700 : 340, qy, `taking ${tag}`],
    system: [720, 470, 'loading the rules'],
    decide: [70, ICON.decide + 30, usedTool ? 'tool needed' : 'no tool needed'],
    mcp: [70, ICON.mcp + 30, 'calling the MCP server'],
    cutoff: [990, 260, 'applying the cutoff'],
    fill: [720, 560, 'filling the context'],
    send: [990, 738, 'sending to Groq'],
    answer: [1110, 250, 'reading the answer'],
    retry: [1110, 250, 'asking for a fix'],
    check: [1110, 600, 'checking the answer'],
  };
  const cursors: CursorSpec[] = [
    { x: coord[stage][0], y: coord[stage][1], op: 1, color: C.purple, label: `Coordinator · ${coord[stage][2]}`, delay: 0, z: 30 },
    ...calls.slice(0, AGENTS.length).map((c, i) => ({
      x: 760 + i * 40,
      y: 300 + i * 26,
      op: at('mcp') ? 1 : 0,
      color: AGENTS[i],
      label: `Search agent ${i + 1} · "${c.query}"`,
      delay: 0.2 + i * 0.25,
      z: 29 - i,
    })),
  ];

  const dashed = `background:${glass(34)};border:1px dashed ${ink(30)};`;
  const solid = `background:${glass(58)};border:1px solid ${ink(16)};`;
  const card = (on: boolean, top: number, h: number) =>
    fit(`position: absolute; left: 14px; top: ${top}px; width: 472px; height: ${h}px; padding: 12px; border-radius: 12px; display: flex; flex-direction: column; gap: 6px; transition: opacity .5s, background .5s; ${on ? `opacity:1;${solid}` : `opacity:0.45;${dashed}`}`);
  const label = (t: string) => <div style={sx(`font-size: 11px; font-weight: 600; color: ${ink(70)}`)}>{t}</div>;
  const results: { source: string; section?: string; score: number; kept: boolean }[] = [
    ...hits.map((h) => ({ source: h.source, section: h.section, score: h.score, kept: true })),
    ...dropped.map((d) => ({ source: d.source, section: d.chunk_index != null ? `chunk ${d.chunk_index}` : undefined, score: d.score, kept: false })),
  ].sort((a, b) => b.score - a.score);
  const req = rpc.find((e: Ev) => e.dir === 'req');

  return (
    <>
      <Header
        tab="llm"
        stepNo={idle ? 0 : step + 1}
        stepTotal={Math.max(1, stages.length)}
        caption={idle ? 'Pick a test question or type your own below to watch the workflow run' : captions[stage]}
        theme={theme}
        setTheme={setTheme}
        status={status}
      />
      <Ribbon names={idle ? ['Question'] : [...stages.map((k) => STAGE_NAME[k]), ...(run.status === 'done' ? [] : ['…'])]} step={idle ? -1 : step} />

      <AppIcon kind="router" name="Tool decision" top={ICON.decide} ring={at('decide') ? glow(C.purple) : ''} />
      <AppIcon kind="qdrant" name={reached('decide') && !usedTool ? 'MCP · not called' : 'MCP server'} top={ICON.mcp} ring={at('mcp') ? glow(C.purple) : ''} />
      <AppIcon kind="llm" name="Groq LLM" top={ICON.llm} ring={at('send') || at('answer') || at('retry') ? glow(C.purple) : ''} />

      <section aria-label="Test questions" style={sx(fit(`position: absolute; left: 150px; top: 96px; width: 380px; height: 600px; ${WIN} z-index: 4`))}>
        <div style={sx(`${WIN_BAR} justify-content: space-between`)}>
          <span>part-c · {LLM_QUESTIONS.length} test questions</span>
          <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>{live ? 'all run live' : `${LLM_DEMO_IDS.length} recorded runs`}</span>
        </div>
        <div style={sx('padding: 12px; display: flex; flex-direction: column; gap: 8px')}>
          {LLM_QUESTIONS.map((r, i) => {
            const can = playable(i);
            const active = !idle && pick.custom === undefined && pick.idx === i;
            const st = active ? (run.status === 'done' && stage === 'check' ? 'shown' : 'running') : !can ? 'needs the live backend' : done.has(i) ? 'done' : 'click to run';
            return (
              <button
                key={r.id}
                className="wk-row"
                disabled={!can}
                onClick={() => ask({ idx: i })}
                style={sx(`height: 56px; padding: 0 12px; border-radius: 12px; border: 1px solid ${ink(13)}; color: var(--ink); text-align: left; display: flex; align-items: center; gap: 10px; transition: box-shadow .3s, background .3s; ${active ? `background:var(--tint);${glow(C.purple)}` : can ? `background:${glass(44)};` : `background:${glass(34)};opacity:0.6;cursor:default;`}`)}
              >
                <span style={sx(`${MONO} font-size: 12px; font-weight: 600; width: 24px; flex: none`)}>{r.id}</span>
                <span style={sx('flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px')}>
                  <span style={sx('font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{r.text}</span>
                  <span style={sx(`font-size: 11px; color: ${ink(70)}`)}>
                    {r.kind} · {st}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <div style={sx(fit(`position: absolute; left: 150px; top: 712px; width: 380px; padding: 12px 14px; border-radius: 14px; background: ${glass(58)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px); font-size: 12px; line-height: 1.5; color: ${ink(88)}; z-index: 4`))}>
        {run.source === 'live'
          ? 'Live: the LLM decides, the tool runs over MCP, weak chunks are cut, Groq answers, the answer is checked.'
          : 'Replay of recorded live runs (the same events the backend streams). Start the backend with API keys to run any question live.'}
      </div>

      <section aria-label="Pipeline" style={sx(fit(`position: absolute; left: 554px; top: 96px; width: 500px; height: 690px; ${WIN} z-index: 4`))}>
        <div style={sx(`${WIN_BAR} justify-content: space-between`)}>
          <span>Pipeline · rag_mcp::answer_traced()</span>
          <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>MCP · stdio JSON-RPC</span>
        </div>

        <div style={sx(card(reached('decide'), 50, 104))}>
          {label('1 · Tool decision (LLM with the tools from tools/list)')}
          {!reached('decide') ? (
            <div style={sx(`font-size: 12px; color: ${ink(70)}`)}>waiting…</div>
          ) : usedTool ? (
            calls.map((c, i) => (
              <div key={i} style={sx(`${MONO} font-size: 12px; display: flex; align-items: center; gap: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>
                <span style={sx(DOT(AGENTS[i % AGENTS.length]))} />
                search_cafe({JSON.stringify({ query: c.query })})
              </div>
            ))
          ) : (
            <div style={sx('font-size: 12px; line-height: 1.45')}>No tool call: a greeting or an off-topic question is answered directly, without café facts.</div>
          )}
          {reached('decide') && decision?.reason && (
            <div style={sx(`font-size: 11px; color: ${ink(70)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)} title={decision.reason}>
              reasoning: {decision.reason}
            </div>
          )}
        </div>

        <div style={sx(card(reached('mcp'), 166, 250))}>
          {label(usedTool || !reached('decide') ? `2 · MCP tools/call → results (cutoff ≥ ${minRel}, within ${maxGap} of the best)` : '2 · MCP · not called')}
          {reached('mcp') && req && (
            <div style={sx(`${MONO} font-size: 11px; color: ${ink(80)}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)} title={req.body}>
              → {req.body}
            </div>
          )}
          {reached('mcp') &&
            results.slice(0, 7).map((r, i) => (
              <div
                key={i}
                style={sx(`height: 22px; display: flex; align-items: center; gap: 8px; font-size: 12px; transition: opacity .4s ease ${i * 0.08}s; ${reached('cutoff') && !r.kept ? 'opacity: 0.45;' : ''}`)}
              >
                <span style={sx(`${MONO} width: 128px; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>{r.source}</span>
                <span style={sx('flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{r.section ?? ''}</span>
                <span style={sx(`width: 70px; height: 6px; border-radius: 3px; background: ${glass(68)}; overflow: hidden; flex: none`)}>
                  <span style={sx(`display: block; height: 6px; width: ${Math.round(r.score * 70)}px; background: ${!reached('cutoff') ? ink(45) : r.kept ? 'var(--ok)' : 'var(--warn)'}`)} />
                </span>
                <span style={sx(`${MONO} width: 40px; flex: none; font-size: 11px`)}>{r.score.toFixed(3)}</span>
                <span
                  style={sx(`width: 56px; flex: none; text-align: center; border-radius: 999px; font-size: 10px; font-weight: 700; transition: opacity .3s; ${reached('cutoff') ? 'opacity:1;' : 'opacity:0;'} ${r.kept ? 'background: var(--jade); color: #FFFFFF;' : `border: 1px solid ${ink(25)}; color: ${ink(60)};`}`)}
                >
                  {r.kept ? 'kept' : 'dropped'}
                </span>
              </div>
            ))}
        </div>

        <div style={sx(card(reached('system'), 428, 248))}>
          {label(`3 · Prompt · system: RAG_SYSTEM_PROMPT (${rules.length} rules) · user: context + question`)}
          {rules.map((t, i) => (
            <div key={i} title={t} style={sx(`font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: ${ink(85)}`)}>
              {i + 1}. {t}
            </div>
          ))}
          <div style={sx('margin-top: 4px; display: flex; flex-wrap: nowrap; gap: 6px; min-height: 26px; overflow: hidden')}>
            {!usedTool && reached('decide') ? (
              <span style={sx(`font-size: 11px; color: ${ink(70)}`)}>not used: the LLM answered without the documents</span>
            ) : reached('fill') ? (
              hits.length ? (
                <>
                  {hits.slice(0, 2).map((h, i) => (
                    <span key={i} style={sx(`${MONO} flex: 0 1 auto; min-width: 0; font-size: 11px; padding: 3px 8px; border-radius: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: var(--tint); border: 1px solid ${ink(16)}`)}>
                      {h.source} · {h.section} ({h.score.toFixed(2)})
                    </span>
                  ))}
                  {hits.length > 2 && (
                    <span title={hits.slice(2).map((h) => `${h.source} · ${h.section} (${h.score.toFixed(2)})`).join('\n')} style={sx(`${MONO} flex: none; font-size: 11px; padding: 3px 8px; border-radius: 8px; background: var(--tint); border: 1px solid ${ink(16)}`)}>
                      +{hits.length - 2} more
                    </span>
                  )}
                </>
              ) : (
                <span style={sx('font-size: 11px')}>context: (no document section was relevant enough)</span>
              )
            ) : (
              <span style={sx(`font-size: 11px; color: ${ink(60)}`)}>context: waiting for the search…</span>
            )}
          </div>
          <div style={sx(fit(`position: absolute; left: 12px; bottom: 12px; width: 448px; height: 46px; padding: 0 8px 0 12px; border-radius: 10px; display: flex; align-items: center; gap: 10px; ${reached('send') || reached('answer') ? solid : dashed}`))}>
            <span style={sx(`flex: 1; min-width: 0; ${MONO} font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>Question: {reached('system') ? (start?.question ?? question) : '…'}</span>
            <span style={sx(`height: 32px; padding: 0 12px; display: grid; place-items: center; border-radius: 9px; font-size: 12px; font-weight: 600; ${at('send') ? `background:${C.purple};color:#FFFFFF;` : 'background:var(--ink);color:var(--paper);'}`)}>Send to Groq</span>
          </div>
        </div>
      </section>

      <section aria-label="Groq LLM" style={sx(fit(`position: absolute; left: 1078px; top: 96px; width: 338px; height: 690px; ${WIN} z-index: 4`))}>
        <div style={sx(WIN_BAR)}>
          <span style={sx(`width: 10px; height: 10px; border-radius: 5px; background: ${at('send') || at('decide') ? 'var(--warn)' : 'var(--ok)'}`)} />
          Groq · {start?.llm_model ?? 'openai/gpt-oss-120b'}
        </div>
        <div style={sx('padding: 14px; display: flex; flex-direction: column; gap: 12px')}>
          <div style={sx(`${MONO} font-size: 11px; color: ${ink(88)}`)}>
            {!reached('answer') ? (at('send') ? `POST /openai/v1/chat/completions · ${prompt?.messages?.length ?? 2} messages` : 'idle · waiting for messages') : answer?.skipped_llm ? 'no context: refusal returned without an LLM call' : `done · ${answer?.ms ?? ''} ms${answers.length > 1 ? ' · after one retry' : ''}`}
          </div>
          <div style={sx(`font-size: 11px; font-weight: 600; color: ${ink(70)}`)}>{run.source === 'live' ? 'Answer' : 'Recorded answer'}</div>
          <div className={`wk-scroll ${reached('answer') && typed.length < answerText.length ? 'wk-caret' : ''}`} style={sx(`height: 300px; padding: 12px; border-radius: 12px; background: ${glass(44)}; font-size: 13px; line-height: 1.55; overflow-y: auto`)}>
            <Md text={typed} />
          </div>
          <div style={sx(`font-size: 11px; font-weight: 600; color: ${ink(70)}`)}>Answer check</div>
          {checks.map((k, i) => (
            <div key={i} style={sx(`min-height: 44px; padding: 8px 10px; border-radius: 10px; display: flex; align-items: center; gap: 10px; font-size: 12px; line-height: 1.4; transition: opacity .4s ease ${i * 0.3}s; ${at('check') ? `opacity:1;background:${glass(44)};` : 'opacity:0;'}`)}>
              <span style={sx(`width: 20px; height: 20px; border-radius: 10px; flex: none; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: var(--paper); background: ${k.ok ? 'var(--ok)' : 'var(--warn)'}`)}>{k.ok ? '✓' : '!'}</span>
              <span>
                {k.rule && <b>{k.rule}: </b>}
                {k.note}
              </span>
            </div>
          ))}
        </div>
      </section>

      <AskBar
        label="Ask part-c"
        shown={pick.custom ?? ''}
        enabled={live !== null}
        placeholder={live === null ? 'Connecting to the backend…' : 'Ask your own question…'}
        onAsk={(q) => {
          ask({ idx: pick.idx, custom: q });
        }}
        prefix={<span style={sx(`${MONO} flex: none; font-size: 13px; padding-right: 12px; border-right: 1px solid ${ink(14)}`)}>$ part-c</span>}
      />
      <Legend
        items={[
          ['Coordinator', C.purple],
          ...(calls.length ? [[`${calls.length} search agent${calls.length === 1 ? '' : 's'}`, calls.slice(0, AGENTS.length).map((_, i) => AGENTS[i])] as [string, string[]]] : []),
        ]}
      />
      <Cursors cursors={idle ? [] : cursors} pulse={pulse} />
    </>
  );
}
