//! Live traces for the visualizer frontend.
//!
//! Each function runs one part of the assignment with the same library code as the
//! `part-*` binaries, and reports every stage as a JSON event on `tx`. The server
//! streams these events to the browser over Server-Sent Events.

use serde_json::{Value, json};
use std::path::Path;
use std::time::Instant;
use tokio::sync::mpsc::UnboundedSender;

use crate::agent::{AgentEvent, ReActAgent};
use crate::documents::is_header;
use crate::mcp::{McpServer, Request};
use crate::mcp_client::McpClient;
use crate::{embedding, llm, store::VectorStore};

pub const COLLECTION: &str = "cafe_chunked";
pub const TOP_K: u64 = 3;

pub struct Config {
    pub qdrant_url: String,
    pub data_dir: String,
}

pub type Tx = UnboundedSender<Value>;

fn send(tx: &Tx, v: Value) {
    let _ = tx.send(v);
}

fn fail(tx: &Tx, stage: &str, err: impl std::fmt::Display) {
    send(tx, json!({ "type": "error", "stage": stage, "message": err.to_string() }));
}

/// Lines of a source document, as the visualizer shows them.
pub fn doc_lines(data_dir: &str, source: &str) -> Vec<String> {
    std::fs::read_to_string(Path::new(data_dir).join(source))
        .map(|t| t.lines().map(str::to_string).collect())
        .unwrap_or_default()
}

/// 1-based line range of the section a chunk came from: its header line through the
/// last non-blank line before the next header. Chunks are `title\n\nHEADER\nbody`.
pub fn section_range(lines: &[String], chunk: &str) -> (String, usize, usize) {
    let header = chunk.lines().nth(2).unwrap_or("").trim().to_string();
    let Some(h) = lines.iter().position(|l| l.trim() == header) else {
        return (header, 1, lines.len().max(1));
    };
    let mut end = h;
    for (i, l) in lines.iter().enumerate().skip(h + 1) {
        if is_header(l) {
            break;
        }
        if !l.trim().is_empty() {
            end = i;
        }
    }
    (header, h + 1, end + 1)
}

/// Retrieval-augmented answer: embed, search, build prompt, ask the LLM.
/// Used by screen A (RAG flow) and screen C (LLM + RAG, with `show_system`).
pub async fn rag(cfg: &Config, question: &str, tx: Tx) {
    let mcp = match in_process_client(cfg).await {
        Ok(c) => c,
        Err(e) => return fail(&tx, "connect", e),
    };
    if let Err(e) = crate::rag_mcp::answer_traced(&mcp, &cfg.data_dir, question, Some(&tx)).await {
        fail(&tx, "llm", e);
    }
}

/// An MCP client connected to an in-process `McpServer`: the same JSON-RPC messages as
/// the stdio transport the `part-*` binaries use, without a child process per request.
pub async fn in_process_client(cfg: &Config) -> anyhow::Result<std::sync::Arc<McpClient>> {
    let server = McpServer::new(&cfg.qdrant_url, &cfg.data_dir).await?;
    let client = McpClient::in_process(std::sync::Arc::new(server));
    client.initialize().await?;
    Ok(std::sync::Arc::new(client))
}

/// Chunks scored per search in the routed flow; only those passing the cutoff are used.
pub const CANDIDATES: u64 = 6;
/// A chunk is used when it scores at least `MIN_SCORE` and within `MAX_GAP` of the best one.
/// Measured on gemini-embedding-2: the right section of a short router query scores
/// 0.61-0.76 and the runner-up noise sits 0.03-0.05 lower. Greetings and off-topic
/// questions never get here (the router answers them directly), so the floor only has to
/// drop chunks that match nothing in particular.
pub const MIN_SCORE: f32 = 0.60;
pub const MAX_GAP: f32 = 0.04;
pub const MAX_USED: usize = 5;

/// "file: SECTION, SECTION, ..." for every document: the router's map of what exists.
pub fn table_of_contents(data_dir: &str) -> String {
    let mut files: Vec<String> = std::fs::read_dir(data_dir)
        .map(|d| {
            d.filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|n| n.ends_with(".txt"))
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
        .iter()
        .map(|f| {
            let heads: Vec<String> = doc_lines(data_dir, f)
                .into_iter()
                .filter(|l| is_header(l) && !l.contains("Wandering Kettle"))
                .map(|l| l.trim().to_string())
                .collect();
            format!("{f}: {}", heads.join(", "))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The visualizer's main flow: the LLM routes the message first; only café questions are
/// embedded and searched, only chunks above the cutoff are opened, and earlier turns of the
/// session go into both the router and the answer prompt.
pub async fn rag_routed(cfg: &Config, question: &str, history: Vec<(String, String)>, tx: Tx) {
    let t0 = Instant::now();
    send(&tx, json!({
        "type": "start", "question": question, "collection": COLLECTION, "top_k": CANDIDATES,
        "embed_model": embedding::MODEL, "llm_model": llm::MODEL,
        "cutoff": { "min_score": MIN_SCORE, "max_gap": MAX_GAP, "max_used": MAX_USED },
    }));
    if !history.is_empty() {
        send(&tx, json!({
            "type": "memory",
            "turns": history.iter().map(|(q, a)| json!({ "q": q, "a": a })).collect::<Vec<_>>(),
        }));
    }

    let t = Instant::now();
    let route = match llm::route(question, &history, &table_of_contents(&cfg.data_dir)).await {
        Ok(r) => r,
        Err(e) => return fail(&tx, "route", e),
    };
    send(&tx, json!({
        "type": "route", "route": route.route, "reason": route.reason,
        "search_query": route.search_query, "search_queries": route.search_queries, "ms": t.elapsed().as_millis(),
    }));

    let messages = if route.route == "cafe" {
        // One embedding per part of the question, in one Gemini call.
        let t = Instant::now();
        let queries: Vec<&str> = route.search_queries.iter().map(String::as_str).collect();
        let vectors = match embedding::embed(&queries).await {
            Ok(v) if v.len() == queries.len() => v,
            Ok(_) => return fail(&tx, "embed", "Gemini returned the wrong number of embeddings"),
            Err(e) => return fail(&tx, "embed", e),
        };
        send(&tx, json!({
            "type": "embedded", "text": route.search_query, "texts": queries, "dims": vectors[0].len(),
            "preview": vectors[0].iter().take(4).collect::<Vec<_>>(), "ms": t.elapsed().as_millis(),
        }));

        // Search agents: one per part of the question, all querying Qdrant at the same time.
        let t = Instant::now();
        let store = match VectorStore::connect(&cfg.qdrant_url).await {
            Ok(s) => s,
            Err(e) => return fail(&tx, "search", e),
        };
        send(&tx, json!({
            "type": "agents", "phase": "search",
            "agents": queries.iter().enumerate().map(|(i, q)| json!({ "id": i + 1, "task": q })).collect::<Vec<_>>(),
        }));
        let searches = futures_util::future::join_all(vectors.into_iter().enumerate().map(|(qi, vector)| {
            let (store, tx) = (&store, &tx);
            async move {
                let t = Instant::now();
                let r = store.search(COLLECTION, vector, CANDIDATES).await;
                let (best, n) = r.as_ref().map(|r| (r.first().map(|x| x.score).unwrap_or(0.0), r.len())).unwrap_or((0.0, 0));
                send(tx, json!({ "type": "agent", "id": qi + 1, "step": "done", "found": n, "best": best, "ms": t.elapsed().as_millis() }));
                r
            }
        }))
        .await;

        // The cutoff is relative to each part's own best score.
        let per_part = MAX_USED.div_ceil(queries.len()).max(1);
        let mut candidates: Vec<Value> = Vec::new();
        let mut picked: Vec<(usize, crate::store::SearchResult)> = Vec::new();
        for (qi, results) in searches.into_iter().enumerate() {
            let results = match results {
                Ok(r) => r,
                Err(e) => return fail(&tx, "search", e),
            };
            let best = results.first().map(|r| r.score).unwrap_or(0.0);
            let mut used_here = 0;
            for r in results {
                let dup = picked.iter().any(|(_, p)| p.source == r.source && p.chunk_index == r.chunk_index);
                let ok = !dup && used_here < per_part && r.score >= MIN_SCORE && r.score >= best - MAX_GAP;
                let lines = doc_lines(&cfg.data_dir, &r.source);
                let (section, from, to) = section_range(&lines, &r.content);
                candidates.push(json!({
                    "source": r.source, "chunk_index": r.chunk_index, "score": r.score, "section": section,
                    "from": from, "to": to, "used": ok, "query": qi,
                }));
                if ok {
                    used_here += 1;
                    picked.push((qi, r));
                }
            }
        }
        // Keep at most MAX_USED, taking each part's best first so every part is answered.
        picked.sort_by(|a, b| b.1.score.total_cmp(&a.1.score));
        let mut kept: Vec<(usize, crate::store::SearchResult)> = Vec::new();
        for round in 0..MAX_USED {
            for (qi, r) in picked.iter() {
                let n_part = kept.iter().filter(|(k, _)| k == qi).count();
                if kept.len() < MAX_USED && n_part == round && !kept.iter().any(|(_, k)| k.source == r.source && k.chunk_index == r.chunk_index) {
                    kept.push((*qi, crate::store::SearchResult { score: r.score, source: r.source.clone(), content: r.content.clone(), chunk_index: r.chunk_index }));
                }
            }
        }
        for c in candidates.iter_mut() {
            let keep = kept.iter().any(|(_, k)| c["source"] == k.source.as_str() && c["chunk_index"] == json!(k.chunk_index));
            if c["used"] == true && !keep {
                c["used"] = json!(false);
            }
        }
        // The same chunk can match two parts: list it once, with its best score.
        candidates.sort_by(|a, b| b["score"].as_f64().unwrap_or(0.0).total_cmp(&a["score"].as_f64().unwrap_or(0.0)));
        let mut seen = std::collections::HashSet::new();
        candidates.retain(|c| seen.insert(format!("{}#{}", c["source"], c["chunk_index"])));
        let hits: Vec<Value> = kept
            .iter()
            .map(|(qi, r)| {
                let lines = doc_lines(&cfg.data_dir, &r.source);
                let (section, from, to) = section_range(&lines, &r.content);
                json!({
                    "source": r.source, "chunk_index": r.chunk_index, "score": r.score, "query": qi,
                    "section": section, "from": from, "to": to, "content": r.content, "lines": lines,
                })
            })
            .collect();
        send(&tx, json!({ "type": "hits", "hits": hits, "candidates": candidates, "queries": queries, "ms": t.elapsed().as_millis() }));

        // Reader agents: one per document that has a used chunk, all at the same time. Each
        // opens the original file, reads all of it, and copies its sections' lines; what they
        // copy is the context the LLM gets.
        let mut docs: Vec<String> = Vec::new();
        for (_, r) in &kept {
            if !docs.contains(&r.source) {
                docs.push(r.source.clone());
            }
        }
        let first_id = queries.len() + 1;
        if !docs.is_empty() {
            send(&tx, json!({
                "type": "agents", "phase": "read",
                "agents": docs.iter().enumerate().map(|(i, d)| json!({
                    "id": first_id + i, "task": d,
                    "chunks": kept.iter().filter(|(_, r)| &r.source == d).map(|(_, r)| r.chunk_index).collect::<Vec<_>>(),
                })).collect::<Vec<_>>(),
            }));
        }
        let t = Instant::now();
        let copied = futures_util::future::join_all(docs.iter().enumerate().map(|(i, doc)| {
            let (tx, kept, id) = (&tx, &kept, first_id + i);
            async move {
                let t = Instant::now();
                send(tx, json!({ "type": "agent", "id": id, "step": "open", "doc": doc }));
                let text = tokio::fs::read_to_string(Path::new(&cfg.data_dir).join(doc)).await.unwrap_or_default();
                let lines: Vec<String> = text.lines().map(str::to_string).collect();
                send(tx, json!({ "type": "agent", "id": id, "step": "read", "doc": doc, "lines": lines.len(), "chars": text.chars().count(), "ms": t.elapsed().as_millis() }));
                let title = lines.iter().find(|l| l.contains("Wandering Kettle")).cloned().unwrap_or_default();
                let mut out: Vec<(Option<usize>, (String, String, f32))> = Vec::new();
                let mut ranges = Vec::new();
                for (_, r) in kept.iter().filter(|(_, r)| &r.source == doc) {
                    let (section, from, to) = section_range(&lines, &r.content);
                    let body = lines[from.saturating_sub(1)..to.min(lines.len())].join("\n");
                    ranges.push(json!({ "section": section, "from": from, "to": to }));
                    out.push((r.chunk_index, (doc.clone(), format!("{title}\n\n{body}"), r.score)));
                }
                let chars: usize = out.iter().map(|(_, (_, c, _))| c.chars().count()).sum();
                send(tx, json!({ "type": "agent", "id": id, "step": "copy", "doc": doc, "ranges": ranges, "chars": chars, "ms": t.elapsed().as_millis() }));
                out
            }
        }))
        .await;
        // Context in the order the chunks were ranked.
        let all: Vec<(Option<usize>, (String, String, f32))> = copied.into_iter().flatten().collect();
        let chunks: Vec<(String, String, f32)> = kept
            .iter()
            .filter_map(|(_, r)| all.iter().find(|(ci, (s, _, _))| s == &r.source && *ci == r.chunk_index).map(|(_, c)| c.clone()))
            .collect();
        if !docs.is_empty() {
            send(&tx, json!({ "type": "collected", "chunks": chunks.len(), "chars": chunks.iter().map(|c| c.1.chars().count()).sum::<usize>(), "ms": t.elapsed().as_millis() }));
        }

        llm::build_rag_prompt_with_history(question, &chunks, &history)
    } else {
        llm::build_direct_prompt(question, &history)
    };
    send(&tx, json!({
        "type": "prompt",
        "messages": messages.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect::<Vec<_>>(),
    }));

    let t = Instant::now();
    match llm::chat(&messages).await {
        Ok(answer) => send(&tx, json!({ "type": "answer", "text": answer, "ms": t.elapsed().as_millis() })),
        Err(e) => return fail(&tx, "llm", e),
    }
    send(&tx, json!({ "type": "done", "ms": t0.elapsed().as_millis() }));
}

/// A scripted MCP client session against the real `McpServer` dispatcher (the same code
/// `part-b` serves over stdio). `at` is the visualizer step each message belongs to.
pub async fn mcp(cfg: &Config, query: &str, tx: Tx) {
    let t0 = Instant::now();
    send(&tx, json!({
        "type": "rpc", "at": 0, "dir": "sys", "id": null, "method": "$ cargo run --bin part-b",
        "body": "MCP server starting (stdio transport)...\nTools: search_cafe, list_sources, get_document",
    }));
    let server = match McpServer::new(&cfg.qdrant_url, &cfg.data_dir).await {
        Ok(s) => s,
        Err(e) => return fail(&tx, "connect", e),
    };

    let mut next_id = 0;
    let mut call = async |at_req: u32, at_res: u32, method: &str, params: Value, label: &str| -> Value {
        next_id += 1;
        let id = next_id;
        let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        send(&tx, json!({ "type": "rpc", "at": at_req, "dir": "req", "id": id, "method": label, "body": req.to_string() }));
        let parsed: Request = serde_json::from_value(req).expect("valid request");
        let resp = serde_json::to_value(server.dispatch(parsed).await).unwrap_or(Value::Null);
        let is_err = resp.get("error").is_some();
        let body = if is_err { resp["error"].clone() } else { resp["result"].clone() };
        send(&tx, json!({
            "type": "rpc", "at": at_res, "dir": if is_err { "err" } else { "res" }, "id": id,
            "method": if is_err { format!("error {}", resp["error"]["code"]) } else { method.to_string() },
            "body": body.to_string(),
        }));
        resp
    };

    call(1, 1, "initialize", json!({ "protocolVersion": crate::mcp::PROTOCOL_VERSIONS[0], "capabilities": {}, "clientInfo": { "name": "visualizer", "version": "0.1.0" } }), "initialize").await;
    call(2, 2, "tools/list", json!({}), "tools/list").await;
    let sources = call(3, 4, "tools/call", json!({ "name": "list_sources", "arguments": {} }), "tools/call · list_sources").await;
    let search = call(5, 6, "tools/call",
        json!({ "name": "search_cafe", "arguments": { "query": query, "top_k": TOP_K } }), "tools/call · search_cafe").await;

    // Open the best search hit; if search failed (e.g. no Gemini key), the first listed file.
    let text_of = |v: &Value| v["result"]["content"][0]["text"].as_str().and_then(|t| serde_json::from_str::<Value>(t).ok());
    let filename = text_of(&search)
        .and_then(|h| h[0]["source"].as_str().map(str::to_string))
        .or_else(|| text_of(&sources).and_then(|s| s[0]["filename"].as_str().map(str::to_string)))
        .unwrap_or_else(|| "menu_drinks.txt".into());
    call(7, 8, "tools/call", json!({ "name": "get_document", "arguments": { "filename": filename } }), "tools/call · get_document").await;
    call(9, 9, "tools/call", json!({ "name": "get_document", "arguments": { "filename": "../secrets.txt" } }), "tools/call · get_document").await;

    send(&tx, json!({ "type": "done", "ms": t0.elapsed().as_millis() }));
}

/// The Part D ReAct agent, with each think / act / observe / answer step streamed.
pub async fn react(cfg: &Config, question: &str, tx: Tx) {
    let t0 = Instant::now();
    let agent = match in_process_client(cfg).await {
        Ok(c) => ReActAgent::new(c).await,
        Err(e) => Err(e),
    };
    let agent = match agent {
        Ok(a) => a,
        Err(e) => return fail(&tx, "connect", e),
    };
    send(&tx, json!({
        "type": "start", "question": question, "llm_model": llm::MODEL, "max_iterations": agent.max_iterations,
        "tools": agent.tool_names(), "transport": "mcp",
    }));
    let (etx, mut erx) = tokio::sync::mpsc::unbounded_channel::<AgentEvent>();
    let forward = {
        let tx = tx.clone();
        tokio::spawn(async move {
            while let Some(e) = erx.recv().await {
                send(&tx, serde_json::to_value(e).unwrap_or(Value::Null));
            }
        })
    };
    let result = agent.run_traced(question, Some(&etx)).await;
    drop(etx);
    let _ = forward.await;
    match result {
        Ok(_) => send(&tx, json!({ "type": "done", "ms": t0.elapsed().as_millis() })),
        Err(e) => fail(&tx, "agent", e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::load_chunked;

    /// The router's table of contents names every document and every chunk's section.
    #[test]
    fn table_of_contents_lists_every_section() {
        let dir = "data/documents";
        let toc = table_of_contents(dir);
        assert_eq!(toc.lines().count(), 7);
        for c in load_chunked(Path::new(dir)).unwrap() {
            let header = c.content.lines().nth(2).unwrap().trim().to_string();
            let line = toc.lines().find(|l| l.starts_with(&format!("{}:", c.source))).unwrap();
            assert!(line.contains(&header), "{header} missing from {line}");
        }
    }

    /// Every chunk the indexer makes must map back to its own header line in the source file.
    #[test]
    fn every_chunk_maps_to_its_section_lines() {
        let dir = "data/documents";
        let chunks = load_chunked(Path::new(dir)).unwrap();
        assert!(chunks.len() > 20);
        for c in &chunks {
            let lines = doc_lines(dir, &c.source);
            let (header, from, to) = section_range(&lines, &c.content);
            assert_eq!(lines[from - 1].trim(), header, "{}", c.id);
            assert!(to >= from && to <= lines.len(), "{}", c.id);
            // The section's last line is part of the chunk text.
            assert!(c.content.contains(lines[to - 1].trim()), "{}", c.id);
        }
    }
}
