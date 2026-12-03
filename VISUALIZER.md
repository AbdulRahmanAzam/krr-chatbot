# Wandering Kettle visualizer

A web page that shows each part of the assignment step by step, with animated cursors. Nothing runs until you ask: type a question (or, on tabs C and D, click one of the listed questions) and the page plays what the backend does for it, then stays on the answer.

| Tab | Shows | Rust code it streams |
|---|---|---|
| A · RAG flow | the routed RAG flow, built from the backend's events (see below) | `live::rag_routed` (llm router, embedding, store, llm, history) |
| B · MCP server | a JSON-RPC session: initialize, tools/list, list_sources, search_cafe, get_document, and the path guard blocking `../secrets.txt` | `live::mcp` → `McpServer::dispatch` |
| C · LLM + RAG | the 8 Part C test questions: the LLM's tool decision, the `search_cafe` call over MCP, the relevance cutoff (≥ 0.62 and within 0.06 of the best), the prompt, Groq's answer, the answer check (and its one retry) | `live::rag` → `rag_mcp::answer_traced` over an in-process MCP client |
| D · ReAct agent | the Part D agent's think / act / observe loop; tools come from MCP `tools/list` and every call runs through MCP | `ReActAgent::run_traced` |

## The RAG flow (tab A)

The steps on tab A are not a fixed script. Each one appears only when the backend sends the event for it, so a greeting and a menu question play out differently:

1. **Memory**: the last 3 RAG turns of this browser's session are loaded from the history file (shown only when there are any).
2. **Route**: the LLM router decides whether the message needs the café documents. It sees the documents' table of contents (every section title) and the conversation so far.
   - `smalltalk` ("hi", "thanks") and `off_topic` ("capital of France") go straight to the LLM: the Embedder and Qdrant are marked *skipped*.
   - `cafe` questions get 1–3 short search queries, one per thing asked, written in the documents' wording ("vegan pastries" → "without animal products pastries"); follow-ups are rewritten with the history ("and what about cats?" → "cat policy").
3. **Embed**: one Gemini embedding per query, in one call.
4. **Scan store**: the Qdrant window lists all 35 stored chunks (real points from `GET /api/store`) while the query vectors are compared with them.
5. **Rank**: the best 6 per query get scores. A chunk is used only if it scores ≥ 0.60 and within 0.04 of its query's best match (at most 5 in total, each part of the question first). Nothing passes → no document is opened and the LLM says it does not have the information.
6. **Agents**: the page only draws the agents the backend actually started for this question (`agents` and `agent` events):
   - **Search agents**: one per search query, running their Qdrant searches in parallel (`join_all`); each reports how many chunks it found, its best score and its time. Small talk and off-topic messages start none.
   - **Reader agents**: one per document that has a used chunk, also in parallel. Each really opens the original file, reads all of it, and copies its sections' lines; what they copy is the context the LLM gets. A FAQ question starts 1 reader; a question touching 4 documents starts 4. No chunk above the cutoff → no reader.
   - The store badges, the context basket (one slot per used chunk, up to 5) and the document windows (stacked, one per reader) follow the same count; the legend shows how many of each ran.
7. **LLM → Answer**: system rules + earlier turns + chunks + question go to Groq; the receipt cites file and lines. The run is saved to the history.

Click the **Qdrant Store** tile to browse every stored chunk by document (payload text, line range, chunks used by the current run). Click **History** to see this browser's past questions and replay one from its recorded events without calling the APIs again.

The cutoff values were measured on the real collection: the right section of a short query scores 0.61–0.76, with the next-best noise 0.03–0.05 lower.

## Run it

```bash
docker compose up -d                 # Qdrant
cargo run --bin part-a               # once, to build the cafe_chunked collection
cp .env.example .env                 # add GEMINI_API_KEY and GROQ_API_KEY

cd frontend && npm install && npm run build && cd ..
cargo run --bin server               # open http://localhost:8787
```

To work on the frontend with hot reload, run `cargo run --bin server` and, in another terminal, `cd frontend && npm run dev`, then open http://localhost:5173 (`/api` is proxied to the Rust server).

Links: `?q=Can%20I%20bring%20my%20dog%3F` asks that question on load (on tabs C and D a listed question is selected, anything else is asked as your own; on tab B it is the `search_cafe` query), `?panel=store` or `?panel=history` opens a panel, `?theme=oolong` starts in the evening palette.

## Live and demo mode

- **Live** (no badge): the events come from the running server, so every route, score, line range and answer is real.
- **Demo replay** (badge in the header, hover for the reason): used when the server, Qdrant or an API key is missing, or when a live run fails. The demo runs use the real documents, chunks and line ranges; their relevance scores and answers are examples. On tab A a greeting plays the no-search route and anything else plays the recorded menu question.

The MCP tab runs live with only Qdrant, because `list_sources` and `get_document` need no API key; without a Gemini key, `search_cafe` shows the real JSON-RPC error.

The page fills any window: on wide screens the panels stretch sideways (up to about 32:9), on taller ones the café scene fills the extra height.

## Server API

- `GET /api/health`: Qdrant, collections and whether the keys are set.
- `GET /api/{rag,llm,mcp,react}?q=...&session=...`: Server-Sent Events, one JSON object per step, then a `saved` event with the history id and a named `end` event. Closing the page cancels the run on the server.
- `GET /api/store`: every point of `cafe_chunked` (payload only) with its section and line range.
- `GET /api/history?session=...&limit=...`: past runs, newest first, without traces. `GET /api/history/{id}`: one run with its full event trace (404 if unknown). Any other `/api/...` path is a 404. `DELETE /api/history?session=...`: forget a session.

History is kept in `var/history.jsonl` (git-ignored; set `HISTORY_FILE` to move it).

## Files

- `src/live.rs`: runs each part with the library code and emits the events; `rag_routed` is tab A's flow, `table_of_contents` the router's map (tests: every chunk maps to its section lines, the table of contents lists every section).
- `src/llm.rs`: `route` (the LLM router), `build_rag_prompt_with_history`, `build_direct_prompt`. `chat` and `chat_with_tools` retry on HTTP 429 as Groq's `retry-after` asks, and fail at once with a clear message when the daily token quota is used up.
- `src/history.rs`: the JSON Lines run history and conversation memory (with a test).
- `src/bin/server.rs`: Axum server, SSE endpoints, store and history endpoints, and the built frontend.
- `src/agent.rs`: `run_traced` reports each ReAct step. The tool calls of one step run in parallel, one worker each (`ms` per result); the ReAct tab shows exactly that many workers.
- `frontend/src/screens/*`: one React component per tab; `components/Panels.tsx` the store browser and history; `lib/store.ts`, `lib/history.ts` their data; `frontend/src/fixtures` the demo runs.
