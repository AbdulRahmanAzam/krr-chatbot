/**
 * Demo runs, used when the Rust server or the API keys are not available.
 * Every run has exactly the event shape that src/live.rs streams. Chunks, line ranges
 * and documents come from the real data/documents files; relevance scores and LLM
 * answers are examples (the answers only state facts that are in the documents).
 */
import type { Ev } from '../lib/api';
import type { Hit } from '../lib/answer';
import { DOCS, chunkContent, docLines, isHeader, sectionRange } from '../lib/docs';
import sessionRaw from './mcp_session.jsonl?raw';
import llmRecorded from './recorded/llm.json';
import reactRecorded from './recorded/react.json';

export const EMBED_MODEL = 'gemini-embedding-2';
export const LLM_MODEL = 'openai/gpt-oss-120b';

export const RAG_SYSTEM_PROMPT = `You are a helpful assistant for The Wandering Kettle café.

RULES:
1. Answer ONLY using the provided context. Do not use prior knowledge.
2. Cite sources by filename after each claim, e.g. (menu_drinks.txt).
3. If the context does not contain enough information, say: "I don't have enough information in our café documents to answer that." If it covers only part of the question, answer that part and say which part the documents do not cover.
4. Keep answers concise and friendly.
5. If a question is unrelated to the café, politely decline and explain you can only help with café-related topics.
6. When something is not in the context, say the documents do not mention it (e.g. "the drink menu (menu_drinks.txt) doesn't list wine") instead of stating that the café does not offer it.`;

export function hit(source: string, section: string, score: number): Hit {
  const lines = docLines(source);
  const [from, to] = sectionRange(lines, section);
  const chunk_index = lines.filter((l) => isHeader(l) && !l.includes('Wandering Kettle')).findIndex((l) => l.trim() === section);
  return { source, section, score, from, to, content: chunkContent(source, section), lines, chunk_index };
}

/** Same text as llm::build_rag_prompt. */
export function ragPrompt(question: string, hits: Hit[]) {
  const context = hits.map((h) => `--- Source: ${h.source} (relevance: ${h.score.toFixed(2)}) ---\n${h.content.trim()}\n\n`).join('');
  return [
    { role: 'system', content: RAG_SYSTEM_PROMPT },
    { role: 'user', content: `Context from café documents:\n\n${context}\nQuestion: ${question}` },
  ];
}

const embedded: Ev = { type: 'embedded', dims: 768, preview: [0.021, -0.114, 0.087, 0.043], ms: 212 };

function ragRun(question: string, hits: Hit[], answer: string, system: boolean): Ev[] {
  return [
    { type: 'start', question, collection: 'cafe_chunked', top_k: 3, embed_model: EMBED_MODEL, llm_model: LLM_MODEL },
    ...(system ? [{ type: 'system', prompt: RAG_SYSTEM_PROMPT }] : []),
    embedded,
    { type: 'hits', hits, ms: 9 },
    { type: 'prompt', messages: ragPrompt(question, hits) },
    { type: 'answer', text: answer, ms: 1480 },
    { type: 'done', ms: 1720 },
  ];
}

// ── A · RAG flow ──

export const RAG_DEFAULT = 'What is on the menu?';

/** Demo of the routed flow (live::rag_routed): router, then search only for café questions. */
export const ragDemo = (q: string): Ev[] => {
  const start = { type: 'start', question: q, collection: 'cafe_chunked', top_k: 6, embed_model: EMBED_MODEL, llm_model: LLM_MODEL, cutoff: { min_score: 0.6, max_gap: 0.04, max_used: 3 } };
  if (/^\s*(hi|hello|hey|salam|thanks|thank you|bye)\b/i.test(q)) {
    return [
      start,
      { type: 'route', route: 'smalltalk', reason: 'A greeting, no café fact asked', search_query: '', ms: 640 },
      { type: 'prompt', messages: [{ role: 'system', content: 'You are the assistant for The Wandering Kettle café. The router decided this message needs no search…' }, { role: 'user', content: q }] },
      { type: 'answer', text: 'Hello! How can I help you with The Wandering Kettle today — the menu, opening hours or allergens?', ms: 520 },
      { type: 'done', ms: 1200 },
    ];
  }
  const used = [hit('menu_food.txt', 'SANDWICHES', 0.76), hit('menu_food.txt', 'PASTRY CASE', 0.74), hit('menu_drinks.txt', 'TEA AND OTHER THINGS', 0.73)];
  const below = [hit('menu_food.txt', 'ALL DAY PLATES', 0.71), hit('allergens.txt', 'WITHOUT MILK', 0.68), hit('menu_drinks.txt', 'ESPRESSO BAR', 0.67)];
  const cand = (h: Hit, u: boolean) => ({ source: h.source, chunk_index: h.chunk_index, score: h.score, section: h.section, from: h.from, to: h.to, used: u });
  const run = ragRun(RAG_DEFAULT, used, [
    '- **Sandwiches** ($4.90–$5.80): ham and comte on baguette, roasted vegetable and hummus, egg salad on milk bread, tuna and cucumber (menu_food.txt).',
    '- **Pastry case** ($2.50–$3.20): croissant, almond croissant, cinnamon roll, lemon poppy seed cake, banana bread (menu_food.txt).',
    '- **Tea and other drinks** ($3.40–$4.80): Assam with steamed milk, genmaicha, chamomile with honey, thick drinking chocolate, yuzu soda (menu_drinks.txt).',
  ].join('\n'), false);
  return [
    { ...start, question: RAG_DEFAULT },
    { type: 'route', route: 'cafe', reason: 'Asks about the menu, which the documents cover', search_query: 'menu food and drinks', ms: 700 },
    ...run.slice(1).map((e) =>
      e.type === 'embedded' ? { ...e, text: 'menu food and drinks' } : e.type === 'hits' ? { ...e, candidates: [...used.map((h) => cand(h, true)), ...below.map((h) => cand(h, false))] } : e,
    ),
  ];
};

// ── C · LLM + RAG ──

export const LLM_QUESTIONS: { id: string; text: string; kind: string }[] = [
  { id: 'Q1', text: 'What coffee drinks do you serve and how much do they cost?', kind: 'menu' },
  { id: 'Q2', text: 'Can I bring my dog to the café?', kind: 'policy' },
  { id: 'Q3', text: 'Do you have dairy-free options for someone who is lactose intolerant?', kind: 'allergens' },
  { id: 'Q4', text: "Who is the owner and what's the story behind the café name?", kind: 'story' },
  { id: 'Q5', text: 'What are your opening hours on Saturday, and is there step-free access?', kind: 'half not in the documents' },
  { id: 'Q6', text: 'What is the capital of France?', kind: 'off-topic: no tool call' },
  { id: 'Q7', text: 'Do you offer catering services for events?', kind: 'not in the documents' },
  { id: 'Q8', text: 'Hi there!', kind: 'greeting: no tool call' },
];

const LLM_DEMOS: Record<string, () => Ev[]> = {
  Q1: () =>
    ragRun(
      LLM_QUESTIONS[0].text,
      [hit('menu_drinks.txt', 'ESPRESSO BAR', 0.84), hit('menu_drinks.txt', 'BREWED COFFEE', 0.79), hit('menu_drinks.txt', 'TEA AND OTHER THINGS', 0.64)],
      "From the espresso bar: espresso $2.80, Americano $3.20, flat white $4.00, café latte $4.20 and mocha $4.60 (menu_drinks.txt). Brewed coffee: a single-origin pour-over that rotates weekly for $4.40, cold brew for $4.00, and refills of the day's brewed coffee for $1.00 (menu_drinks.txt).",
      true,
    ),
  Q6: () =>
    ragRun(
      LLM_QUESTIONS[5].text,
      [hit('hours_access.txt', 'WHERE WE ARE', 0.39), hit('story.txt', 'THE NAME', 0.37), hit('faq.txt', 'PAYMENT', 0.35)],
      'Sorry, I can only help with questions about The Wandering Kettle, like our menu, opening hours, or how to find us. Is there anything about the café I can help with?',
      true,
    ),
  Q7: () =>
    ragRun(
      LLM_QUESTIONS[6].text,
      [hit('faq.txt', 'DO YOU TAKE RESERVATIONS?', 0.61), hit('faq.txt', 'TAKEAWAY', 0.54), hit('menu_food.txt', 'SANDWICHES', 0.52)],
      "I don't have enough information in our café documents to answer that. The closest thing I found: for groups of five or more, send a message the day before and the café will hold the long table by the window (faq.txt).",
      true,
    ),
};

// Live runs recorded from the server (frontend/scripts/record-demos.py), keyed by question.
const LLM_RECORDED = llmRecorded as unknown as Record<string, Ev[]>;
const recordedId = (id: string) => LLM_RECORDED[LLM_QUESTIONS.find((x) => x.id === id)?.text ?? ''] !== undefined;

export const LLM_DEMO_IDS = LLM_QUESTIONS.map((x) => x.id).filter((id) => recordedId(id) || id in LLM_DEMOS);
export const llmDemo = (q: string): Ev[] => {
  if (LLM_RECORDED[q]) return LLM_RECORDED[q];
  const id = LLM_QUESTIONS.find((x) => x.text === q)?.id;
  if (id && LLM_DEMOS[id]) return LLM_DEMOS[id]();
  const first = LLM_QUESTIONS.find((x) => LLM_RECORDED[x.text]);
  return first ? LLM_RECORDED[first.text] : LLM_DEMOS.Q1();
};

// ── B · MCP server ──

export const MCP_DEFAULT = 'tea';
const session: Ev[] = sessionRaw
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

const rpcBody = (text: string) => JSON.stringify({ content: [{ type: 'text', text }] });

export const mcpDemo = (q: string): Ev[] => {
  const query = q === MCP_DEFAULT ? q : MCP_DEFAULT;
  const hits = [hit('menu_drinks.txt', 'TEA AND OTHER THINGS', 0.86), hit('menu_drinks.txt', 'BREWED COFFEE', 0.71), hit('menu_drinks.txt', 'ESPRESSO BAR', 0.66)];
  const items = hits.map((h) => ({ score: h.score, source: h.source, chunk_index: h.chunk_index, content: h.content }));
  const req = (id: number, at: number, label: string, name: string, args: object): Ev => ({
    type: 'rpc', at, dir: 'req', id, method: label,
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  });
  // initialize, tools/list and list_sources are the real server's replies (recorded).
  const head = session.filter((e) => e.type === 'rpc' && e.at <= 4);
  return [
    ...head,
    req(4, 5, 'tools/call · search_cafe', 'search_cafe', { query, top_k: 3 }),
    { type: 'rpc', at: 6, dir: 'res', id: 4, method: 'tools/call', body: rpcBody(JSON.stringify(items, null, 2)) },
    req(5, 7, 'tools/call · get_document', 'get_document', { filename: 'menu_drinks.txt' }),
    { type: 'rpc', at: 8, dir: 'res', id: 5, method: 'tools/call', body: rpcBody(DOCS['menu_drinks.txt']) },
    ...session.filter((e) => e.type === 'rpc' && e.at === 9),
    { type: 'done', ms: 640 },
  ];
};

// ── D · ReAct agent ──

export const REACT_SCENARIOS: { id: string; q: string; kind: string }[] = [
  { id: 'CH', q: "I'm planning to visit the café with my cat. Can I sit outside, what food options are available, and are there any allergy considerations I should know about?", kind: 'challenge test' },
  { id: 'S1', q: 'What are the cheapest items I can get — both food and drinks?', kind: 'multi-tool' },
  { id: 'S2', q: "I'm vegan and free on Wednesday — can I visit and what can I eat?", kind: 'multi-step' },
  { id: 'S3', q: 'What guidelines do staff follow for opening and closing the café?', kind: 'deep retrieval' },
  { id: 'S4', q: "Compare the café's story with its allergen policy — what do they have in common?", kind: 'cross-document' },
  { id: 'S5', q: 'What is the WiFi password and can I book a private room?', kind: 'partial info' },
];

/** Same text as ReActAgent::tool_search. */
const searchResult = (hits: [string, string, number][]) =>
  hits.map(([src, sec, s], i) => `Result ${i + 1} [score=${s.toFixed(4)}, source=${src}]:\n${chunkContent(src, sec).trim()}\n\n`).join('');
/** Same text as ReActAgent::tool_list_sources. */
const listResult = () => 'Available documents:\n' + Object.keys(DOCS).map((n) => `- ${n} (${DOCS[n].length} chars)\n`).join('');

const call = (name: string, args: object) => ({ name, args: JSON.stringify(args) });

const REACT_DEMOS: Record<string, () => Ev[]> = {
  S2: () => [
    { type: 'think', it: 1, text: 'Two things to check: vegan options, and whether the café is open on Wednesday. I will search for both.' },
    { type: 'act', it: 1, calls: [call('search_cafe', { query: 'vegan plant based food' }), call('search_cafe', { query: 'opening hours Wednesday' })] },
    { type: 'observe', it: 1, results: [
      { ...call('search_cafe', { query: 'vegan plant based food' }), result: searchResult([['allergens.txt', 'WITHOUT ANIMAL PRODUCTS', 0.82], ['allergens.txt', 'WITHOUT MILK', 0.71]]) },
      { ...call('search_cafe', { query: 'opening hours Wednesday' }), result: searchResult([['hours_access.txt', 'WHEN WE ARE OPEN', 0.8], ['story.txt', 'THE ROASTING', 0.62]]) },
    ] },
    { type: 'think', it: 2, text: 'Wednesday shows as closed, which changes the answer. I will read the full hours document to confirm why.' },
    { type: 'act', it: 2, calls: [call('get_document', { filename: 'hours_access.txt' })] },
    { type: 'observe', it: 2, results: [{ ...call('get_document', { filename: 'hours_access.txt' }), result: DOCS['hours_access.txt'], hl: [[7, 7], [13, 15]] }] },
    { type: 'answer', it: 3, text: 'Unfortunately the café is closed every Wednesday, because that is when the roasting happens (hours_access.txt). On any other day, these are fully plant based: the roasted vegetable and hummus sandwich, the mushroom toast if they leave off the butter, the rice porridge and the yuzu soda. Most days the soup is as well, so ask on the day (allergens.txt).' },
  ],
  S3: () => [
    { type: 'think', it: 1, text: 'Staff procedures are probably in their own document. I will list the sources first.' },
    { type: 'act', it: 1, calls: [call('list_sources', {})] },
    { type: 'observe', it: 1, results: [{ ...call('list_sources', {}), result: listResult(), found: 'staff_handbook.txt' }] },
    { type: 'think', it: 2, text: 'staff_handbook.txt looks like the right one. I will read it in full to get the opening and closing steps.' },
    { type: 'act', it: 2, calls: [call('get_document', { filename: 'staff_handbook.txt' })] },
    { type: 'observe', it: 2, results: [{ ...call('get_document', { filename: 'staff_handbook.txt' }), result: DOCS['staff_handbook.txt'], hl: [[3, 13], [15, 23]] }] },
    { type: 'answer', it: 3, text: 'Opening: arrive 40 minutes early and switch the espresso machine on first (it needs half an hour). While it heats, grind and discard a first dose, wipe the window bench, fill the water jug, put the slate outside and count the $300 float, then pull a test shot (30 g out from 18 g in, about 28 seconds). Closing: last order is 15 minutes before closing time. Then backflush the machine, rinse the drip tray, run the grinder empty, wipe the steam wands, take the cash to the safe upstairs, put leftover milk in the staff fridge, and turn the water heater off at the wall (staff_handbook.txt).' },
  ],
  S5: () => [
    { type: 'think', it: 1, text: 'Two parts: the WiFi password, and private room bookings. I will search for each.' },
    { type: 'act', it: 1, calls: [call('search_cafe', { query: 'wifi password' }), call('search_cafe', { query: 'book a private room' })] },
    { type: 'observe', it: 1, results: [
      { ...call('search_cafe', { query: 'wifi password' }), result: searchResult([['faq.txt', 'IS THERE WIRELESS INTERNET?', 0.84], ['faq.txt', 'POWER OUTLETS', 0.63]]) },
      { ...call('search_cafe', { query: 'book a private room' }), result: searchResult([['faq.txt', 'DO YOU TAKE RESERVATIONS?', 0.58], ['hours_access.txt', 'WHERE WE ARE', 0.44]]) },
    ] },
    { type: 'think', it: 2, text: 'Nothing mentions private rooms. Rule 4: say so instead of guessing, and offer the closest fact.' },
    { type: 'answer', it: 2, text: "The WiFi network is kettle-guest, and the password is printed on the back of the paper coaster under your cup. It changes every month (faq.txt). I couldn't find anything about private rooms in the café's documents. The closest option: for groups of five or more, send a message the day before and they will hold the long table by the window (faq.txt)." },
  ],
};

// Live runs recorded from the server (frontend/scripts/record-demos.py react), keyed by question.
const REACT_RECORDED = reactRecorded as unknown as Record<string, Ev[]>;

export const REACT_DEMO_IDS = REACT_SCENARIOS.filter((s) => REACT_RECORDED[s.q] || s.id in REACT_DEMOS).map((s) => s.id);
export const reactDemo = (q: string): Ev[] => {
  if (REACT_RECORDED[q]) return REACT_RECORDED[q];
  const id = REACT_SCENARIOS.find((s) => s.q === q)?.id;
  // A question without a recording replays S5, under S5's own question (never under someone else's).
  const use = id && REACT_DEMOS[id] ? id : 'S5';
  const question = REACT_SCENARIOS.find((s) => s.id === use)!.q;
  return [{ type: 'start', question, llm_model: LLM_MODEL, max_iterations: 8 }, ...REACT_DEMOS[use](), { type: 'done', ms: 5200 }];
};
