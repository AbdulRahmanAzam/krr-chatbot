//! HTTP server for the Wandering Kettle visualizer.
//!
//!   cargo run --bin server            # then open http://localhost:8787
//!
//! GET /api/health        backend status (Qdrant, API keys, models)
//! GET /api/rag?q=...&session=...  routed RAG flow (router -> maybe search -> LLM), with memory
//! GET /api/llm?q=...     same, plus the system prompt (screen C)
//! GET /api/mcp?q=...     an MCP client session against the real server dispatcher
//! GET /api/react?q=...   the Part D ReAct agent, step by step
//! GET /api/store         every chunk stored in the Qdrant collection (payload, no vectors)
//! GET /api/history?session=...   past runs, newest first;  GET /api/history/{id}  one run's trace
//! DELETE /api/history?session=... forget a session
//!
//! Anything else is served from frontend/dist (the built React app).

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::get;
use axum::http::StatusCode;
use axum::{Json, Router};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_stream::wrappers::UnboundedReceiverStream;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use wandering_kettle::live::{self, Config};
use wandering_kettle::{embedding, history, llm};

type AppState = Arc<Config>;

#[derive(Deserialize)]
struct Ask {
    q: Option<String>,
    session: Option<String>,
}

/// What a run is, for the history file.
struct Meta {
    screen: &'static str,
    question: String,
    session: String,
}

fn session_of(ask: &Ask) -> String {
    ask.session.clone().unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect()
}

const MAX_QUESTION: usize = 500;

fn question(ask: &Ask, default: &str) -> String {
    let q = ask.q.clone().unwrap_or_default();
    let q = q.trim();
    let q = if q.is_empty() { default } else { q };
    q.chars().take(MAX_QUESTION).collect()
}

/// Runs `job` in the background and streams every JSON event it sends, then closes.
/// A run that finishes without an error is saved to the history file, and a last
/// `saved` event tells the page its id.
fn stream<F, Fut>(meta: Meta, job: F) -> Sse<impl Stream<Item = Result<Event, Infallible>>>
where
    F: FnOnce(live::Tx) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let (inner_tx, mut inner_rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    // If the browser goes away, the stream (and its receiver) is dropped: stop the job too,
    // so a closed tab does not keep calling Gemini and Groq.
    let watch = tx.clone();
    let work = job(inner_tx);
    tokio::spawn(async move {
        let forward = async {
            let mut got = Vec::new();
            while let Some(v) = inner_rx.recv().await {
                got.push(v.clone());
                let _ = tx.send(v);
            }
            let ok = got.iter().any(|e| e["type"] == "done") && !got.iter().any(|e| e["type"] == "error");
            if ok {
                match history::save(meta.screen, &meta.session, &meta.question, &got) {
                    Ok(id) => {
                        let _ = tx.send(json!({ "type": "saved", "id": id }));
                    }
                    Err(e) => eprintln!("history: {e}"),
                }
            }
        };
        tokio::select! {
            _ = async { tokio::join!(work, forward) } => {}
            _ = watch.closed() => {}
        }
    });
    let events = UnboundedReceiverStream::new(rx)
        .map(|v| Ok(Event::default().data(v.to_string())))
        .chain(futures_util::stream::once(async { Ok(Event::default().event("end").data("{}")) }));
    Sse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(10)))
}

async fn rag(State(cfg): State<AppState>, Query(ask): Query<Ask>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let q = question(&ask, "What is on the menu?");
    let session = session_of(&ask);
    let memory = history::turns(&session, MEMORY_TURNS);
    let meta = Meta { screen: "rag", question: q.clone(), session };
    stream(meta, move |tx| async move { live::rag_routed(&cfg, &q, memory, tx).await })
}

/// Earlier turns of a session that go into the router and the answer prompt.
const MEMORY_TURNS: usize = 3;

async fn llm_rag(State(cfg): State<AppState>, Query(ask): Query<Ask>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let q = question(&ask, "What coffee drinks do you serve and how much do they cost?");
    let meta = Meta { screen: "llm", question: q.clone(), session: session_of(&ask) };
    stream(meta, move |tx| async move { live::rag(&cfg, &q, tx).await })
}

async fn mcp(State(cfg): State<AppState>, Query(ask): Query<Ask>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let q = question(&ask, "tea");
    let meta = Meta { screen: "mcp", question: q.clone(), session: session_of(&ask) };
    stream(meta, move |tx| async move { live::mcp(&cfg, &q, tx).await })
}

async fn react(State(cfg): State<AppState>, Query(ask): Query<Ask>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let q = question(&ask, "What is the WiFi password and can I book a private room?");
    let meta = Meta { screen: "react", question: q.clone(), session: session_of(&ask) };
    stream(meta, move |tx| async move { live::react(&cfg, &q, tx).await })
}

async fn health(State(cfg): State<AppState>) -> Json<Value> {
    // Qdrant's REST port sits next to the gRPC port the client uses (6334 -> 6333).
    let rest = cfg.qdrant_url.replace(":6334", ":6333");
    let collections = match reqwest::Client::new()
        .get(format!("{rest}/collections"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
    {
        Ok(r) => r.json::<Value>().await.ok().map(|v| {
            v["result"]["collections"]
                .as_array()
                .map(|a| a.iter().filter_map(|c| c["name"].as_str().map(str::to_string)).collect::<Vec<_>>())
                .unwrap_or_default()
        }),
        Err(_) => None,
    };
    let key = |k: &str| std::env::var(k).map(|v| !v.trim().is_empty()).unwrap_or(false);
    Json(json!({
        "ok": true,
        "qdrant": collections.is_some(),
        "collections": collections.unwrap_or_default(),
        "gemini_key": key("GEMINI_API_KEY"),
        "groq_key": key("GROQ_API_KEY"),
        "embed_model": embedding::MODEL,
        "llm_model": llm::MODEL,
        "collection": live::COLLECTION,
    }))
}

/// Every point of the chunked collection, read with Qdrant's REST scroll API, plus the
/// line range each chunk covers in its source document.
async fn store(State(cfg): State<AppState>) -> Json<Value> {
    let rest = cfg.qdrant_url.replace(":6334", ":6333");
    let http = reqwest::Client::new();
    let col = live::COLLECTION;
    let info = http.get(format!("{rest}/collections/{col}")).timeout(Duration::from_secs(3)).send().await;
    let Ok(info) = info else {
        return Json(json!({ "ok": false, "error": "Qdrant is not reachable" }));
    };
    let info: Value = info.json().await.unwrap_or_default();
    let mut points = Vec::new();
    let mut offset = Value::Null;
    loop {
        let body = json!({ "limit": 256, "with_payload": true, "with_vector": false, "offset": offset });
        let page: Value = match http.post(format!("{rest}/collections/{col}/points/scroll")).json(&body).timeout(Duration::from_secs(5)).send().await {
            Ok(r) => r.json().await.unwrap_or_default(),
            Err(e) => return Json(json!({ "ok": false, "error": e.to_string() })),
        };
        for p in page["result"]["points"].as_array().cloned().unwrap_or_default() {
            let source = p["payload"]["source"].as_str().unwrap_or("").to_string();
            let content = p["payload"]["content"].as_str().unwrap_or("").to_string();
            let lines = live::doc_lines(&cfg.data_dir, &source);
            let (section, from, to) = live::section_range(&lines, &content);
            points.push(json!({
                "id": p["id"], "source": source, "chunk_index": p["payload"]["chunk_index"],
                "section": section, "from": from, "to": to, "chars": content.chars().count(), "content": content,
            }));
        }
        offset = page["result"]["next_page_offset"].clone();
        if offset.is_null() {
            break;
        }
    }
    Json(json!({
        "ok": true,
        "collection": col,
        "dims": info["result"]["config"]["params"]["vectors"]["size"],
        "distance": info["result"]["config"]["params"]["vectors"]["distance"],
        "points": points,
    }))
}

#[derive(Deserialize)]
struct HistoryQuery {
    session: Option<String>,
    limit: Option<usize>,
}

async fn history_list(Query(h): Query<HistoryQuery>) -> Json<Value> {
    let session = h.session.filter(|s| !s.is_empty());
    Json(json!({ "runs": history::list(session.as_deref(), h.limit.unwrap_or(50).min(500)) }))
}

async fn history_get(Path(id): Path<String>) -> (StatusCode, Json<Value>) {
    match history::get(&id) {
        Some(run) => (StatusCode::OK, Json(run)),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" }))),
    }
}

/// Unknown `/api/...` paths are a 404, not the page (which every other path falls back to).
async fn api_not_found() -> (StatusCode, Json<Value>) {
    (StatusCode::NOT_FOUND, Json(json!({ "error": "unknown API route" })))
}

async fn history_clear(Query(h): Query<HistoryQuery>) -> (StatusCode, Json<Value>) {
    match h.session.filter(|s| !s.is_empty()) {
        Some(s) => match history::clear(&s) {
            Ok(n) => (StatusCode::OK, Json(json!({ "ok": true, "removed": n }))),
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e.to_string() }))),
        },
        None => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "session is required" }))),
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    let cfg = Arc::new(Config {
        qdrant_url: std::env::var("QDRANT_URL").unwrap_or_else(|_| "http://localhost:6334".into()),
        data_dir: std::env::var("DATA_DIR").unwrap_or_else(|_| "data/documents".into()),
    });
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);

    let dist = std::env::var("FRONTEND_DIST").unwrap_or_else(|_| "frontend/dist".into());
    let spa = ServeDir::new(&dist).fallback(ServeFile::new(format!("{dist}/index.html")));

    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/rag", get(rag))
        .route("/api/llm", get(llm_rag))
        .route("/api/mcp", get(mcp))
        .route("/api/react", get(react))
        .route("/api/store", get(store))
        .route("/api/history", get(history_list).delete(history_clear))
        .route("/api/history/{id}", get(history_get))
        .route("/api/{*rest}", axum::routing::any(api_not_found))
        .with_state(cfg)
        .fallback_service(spa)
        .layer(CorsLayer::permissive());

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    println!("Wandering Kettle visualizer on http://localhost:{port}");
    axum::serve(listener, app).await?;
    Ok(())
}
