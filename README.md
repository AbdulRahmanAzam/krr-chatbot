# The Wandering Kettle: RAG, MCP and a ReAct agent in Rust

A question-answering assistant for a fictional café, built in four parts:

| Part | What it does | Run | Code |
|---|---|---|---|
| A · RAG pipeline | embeds the café documents, stores them in a vector database, retrieves by similarity; compares semantic vs keyword search and whole documents vs section chunks | `cargo run --bin part-a` | `src/bin/part_a.rs`, `documents.rs`, `embedding.rs`, `store.rs` |
| B · MCP | the retrieval exposed as an MCP server, written twice (raw JSON-RPC 2.0, then the official Rust SDK), plus a client that shows the round trip | `cargo run --bin part-b -- --demo` | `mcp.rs`, `mcp_sdk.rs`, `mcp_client.rs`, `tools.rs` |
| C · LLM + RAG | the LLM decides whether to call the MCP search tool; weak matches are cut; the answer is grounded, cited and checked | `cargo run --bin part-c` | `rag_mcp.rs`, `llm.rs` |
| D · ReAct agent | a hand-written think → act → observe loop; the app runs every tool call over MCP and feeds the result back | `cargo run --bin part-d` | `agent.rs` |

A web visualizer (`cargo run --bin server`, then http://localhost:8787) plays each part step by step from the backend's real events; see [VISUALIZER.md](VISUALIZER.md).

Recorded outputs of every part are in [`results/`](results/).

## Setup

Requirements: Rust 1.85+ (edition 2024), Docker, Node 20+ (only for the visualizer), a Gemini API key (embeddings) and a Groq API key (LLM). Both have free tiers.

```bash
docker compose up -d                 # Qdrant on :6333 (REST) and :6334 (gRPC)
cp .env.example .env                 # then fill in GEMINI_API_KEY and GROQ_API_KEY
cargo run --bin part-a               # builds the cafe_whole and cafe_chunked collections (run once first)
cargo run --bin part-b -- --demo
cargo run --bin part-c
cargo run --bin part-d
cargo test                           # 24 unit tests, no API keys or Qdrant needed
```

Every binary reads `.env` itself. Optional settings: `QDRANT_URL` (default `http://localhost:6334`), `DATA_DIR` (default `data/documents`), `GROQ_MAX_WAIT` (longest rate-limit wait in seconds, default 90; Groq's free tier allows 8,000 tokens a minute and 200,000 a day, so set e.g. `GROQ_MAX_WAIT=1200` for long batch runs). Parts C and D also take a question of your own: `cargo run --bin part-d -- "Can I bring my cat?"`; `cargo run --bin part-d -- --errors` runs only the error-handling checks.

## Architecture

```
                ┌──────────────────────── Part D: ReAct loop (agent.rs) ───────────────────────┐
question ──▶    │  LLM (Groq gpt-oss-120b) ──tool calls──▶ app ──JSON-RPC──▶ MCP server ──▶ tools │
                │      ▲                                     │                                    │
                │      └──────────── tool results ◀──────────┘    search_cafe · list_sources ·    │
                └─────────────────────────────────────────────────get_document (tools.rs) ───────┘
                                                                          │
Part C (rag_mcp.rs): LLM decides → MCP search_cafe → cutoff → context → answer → check
                                                                          │
Part A: documents ──chunk by section──▶ Gemini embeddings (768-d) ──▶ Qdrant (cosine) ◀── query vector
```

- **Embeddings**: Gemini `gemini-embedding-2`, 768 dimensions, one batch call for many texts.
- **Vector database**: Qdrant (cosine distance), collections `cafe_whole` (7 documents) and `cafe_chunked` (35 sections, payload `source`, `chunk_index`, `doc_id`, `content`).
- **LLM**: Groq `openai/gpt-oss-120b`, OpenAI-compatible chat and tool calling, retried on rate limits.
- **MCP transport**: stdio (one JSON object per line). Parts C and D start the MCP server as a child process and talk to it as a client; the web server uses the same client in-process.

## How each requirement is met

**Part A: RAG pipeline**
- Loading, embedding, storing, similarity search: `part_a.rs` steps 1–2, 10 labelled questions, top-3 with scores.
- Roles: the embedding model turns text into vectors whose distance reflects meaning; the vector database stores them and finds the nearest ones (cosine similarity); top-K sets how many chunks reach the LLM.
- Semantic vs keyword: step 3 compares a keyword baseline (`documents::keyword_search`, exact word counts) with vector search on paraphrased questions.
- Improvement: section-level chunking with metadata (step 4), top-K tuning (step 5), metadata filtering with a Qdrant payload filter (step 6), each with before/after numbers.

**Part B: MCP**
- Raw implementation: `mcp.rs` parses JSON-RPC 2.0 by hand: `initialize` (version negotiation), `ping`, `tools/list` (JSON Schemas), `tools/call`, notifications, error codes −32700/−32600/−32601/−32602, `isError` results.
- SDK implementation: `mcp_sdk.rs` uses `rmcp`, the official Rust MCP SDK: `#[tool]` methods, schemas generated from Rust types.
- Server, client, tools: the server owns the tools and data; the client (`mcp_client.rs`) starts it, sends requests and matches replies by id; the tools are `search_cafe`, `list_sources`, `get_document`.
- Round trip: `part-b --demo` prints the whole JSON-RPC exchange for both servers, and the SDK's own client against the hand-written server (interoperability).
- MCP vs calling retrieval directly: the tool contract (names, schemas, errors) is discovered at run time, so any MCP client or LLM app can use the café data without linking its code; the server is a separate process with its own access rules (the path guard).

**Part C: LLM + RAG**
- The LLM gets the `search_cafe` tool from `tools/list` and decides whether to call it (greetings and off-topic questions are answered without it).
- The app invokes the tool over MCP, keeps chunks scoring ≥ 0.62 and within 0.06 of the best, and builds the prompt from them.
- Safeguards against hallucination: prompt rules (context only, cite files, say what is missing, decline off-topic), the relevance cutoff (no weak context reaches the LLM; an empty context returns the refusal without an LLM call), and an answer check (cited files must have been retrieved; an ungrounded answer gets one retry with the problem stated).
- 8 test questions including off-topic, not-in-documents, half-in-documents and a greeting.

**Part D: ReAct agent**
- The loop is explicit (`agent.rs`): each iteration the LLM returns tool calls or a final answer; the application executes the calls (in parallel when there are several) through MCP and appends each result as a `tool` message, so the conversation carries all evidence forward.
- Error handling: maximum iterations (then one forced answer from the evidence), unknown tool, malformed JSON arguments, non-object arguments, missing arguments, invalid or missing files, tool failures. Errors go back to the LLM as tool results so it can correct itself; `part-d --errors` shows each case.
- Challenge test: "visiting with my cat, outdoor seating, food options, allergy considerations" is scenario 1 of `part-d`; the final answer separates what the documents confirm from what they don't mention.

## Results (from `results/`)

| Measure | Result |
|---|---|
| Top-1 right document, whole documents (10 questions) | 9/10 |
| Top-1 right document / section, chunked | 10/10 / 10/10 |
| Mean top-1 similarity, whole → chunked | 0.698 → 0.761 |
| Context sent to the LLM (top-3), whole → chunked | 4,556 → 1,062 characters |
| Paraphrased questions, keyword → semantic | 3/6 → 5/6 right document |
| Part C answer checks | 8/8 questions |

## Design choices

- **Rust and Qdrant instead of Python and ChromaDB.** The concepts are the same: ChromaDB's collection, `add`, `query(n_results=k)` map to Qdrant's collection, `upsert`, `query(limit=k)`; both default to cosine-style similarity. Qdrant runs as a separate service (Docker), which is closer to production, and Rust gives a typed, concurrent agent loop (parallel tool calls with `join_all`).
- **Section chunking** because the café documents are written as titled sections; each chunk keeps the document title so it stands alone.
- **Hosted models** (Gemini embeddings, Groq LLM) instead of local ones so the project runs on any laptop; the keys stay in `.env`, which is git-ignored, and are sent in headers, never in URLs or logs.
- **Security**: `get_document` accepts only the exact filenames `list_sources` returns, so path traversal (`../.env`, `C:\…`, absolute paths) is refused; this is unit-tested.

## Project layout

```
src/
  documents.rs   loading, section chunking, keyword baseline
  embedding.rs   Gemini embeddings
  store.rs       Qdrant: create, upsert, search, filtered search
  tools.rs       the three café tools (shared by both MCP servers)
  mcp.rs         MCP server, raw JSON-RPC 2.0
  mcp_sdk.rs     MCP server, official rmcp SDK
  mcp_client.rs  MCP client (stdio child process or in-process)
  llm.rs         Groq chat, tool calling, prompts, router
  rag_mcp.rs     Part C pipeline and safeguards
  agent.rs       Part D ReAct agent
  live.rs, history.rs, bin/server.rs   the web visualizer's backend
  bin/part_*.rs  one binary per part
data/documents/  the 7 café documents
frontend/        the visualizer (React + Vite)
results/         recorded output of each part
```
