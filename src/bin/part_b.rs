//! Part B: exposing the café retrieval as an MCP server.
//!
//!   cargo run --bin part-b              raw JSON-RPC server on stdio (src/mcp.rs)
//!   cargo run --bin part-b -- --sdk     the same tools through the official Rust SDK (src/mcp_sdk.rs)
//!   cargo run --bin part-b -- --demo    client demo: starts each server as a child process and
//!                                       prints the JSON-RPC round trip (initialize → tools/list
//!                                       → tools/call ×4, including two error cases)

use anyhow::Result;
use serde_json::{Value, json};
use wandering_kettle::config;
use wandering_kettle::mcp_client::McpClient;

#[tokio::main]
async fn main() -> Result<()> {
    config::load_env();
    let (qdrant_url, data_dir) = (config::qdrant_url(), config::data_dir());
    let args: Vec<String> = std::env::args().collect();

    if args.iter().any(|a| a == "--demo") {
        return demo().await;
    }
    eprintln!("MCP server starting (stdio transport, {} implementation)...", if args.iter().any(|a| a == "--sdk") { "rmcp SDK" } else { "raw JSON-RPC" });
    eprintln!("Tools: search_cafe, list_sources, get_document");
    eprintln!("Waiting for JSON-RPC requests on stdin...\n");
    if args.iter().any(|a| a == "--sdk") {
        wandering_kettle::mcp_sdk::serve_stdio(&qdrant_url, &data_dir).await
    } else {
        wandering_kettle::mcp::McpServer::new(&qdrant_url, &data_dir).await?.run().await
    }
}

/// Shortens long JSON strings (document text, search results) so the transcript stays
/// readable; the structure is unchanged. Also used to sanitize the report example.
fn shorten(v: &Value) -> Value {
    match v {
        Value::String(s) if s.chars().count() > 160 => Value::String(format!("{}… [{} chars]", s.chars().take(150).collect::<String>(), s.chars().count())),
        Value::Array(a) => Value::Array(a.iter().map(shorten).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), shorten(v))).collect()),
        other => other.clone(),
    }
}

/// One line describing a tool result: a list of documents or hits, or the first line of text.
fn summary(text: &str) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Array(items)) if items.iter().all(|i| i.get("filename").is_some()) => {
            format!("{} documents: {}", items.len(), items.iter().filter_map(|i| i["filename"].as_str()).collect::<Vec<_>>().join(", "))
        }
        Ok(Value::Array(items)) => format!(
            "{} hits: {}",
            items.len(),
            items.iter().map(|i| format!("{} #{} ({:.3})", i["source"].as_str().unwrap_or("?"), i["chunk_index"], i["score"].as_f64().unwrap_or(0.0))).collect::<Vec<_>>().join(", ")
        ),
        _ => {
            let first = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
            let more = text.lines().count();
            format!("{}{}", first.chars().take(90).collect::<String>(), if more > 1 { format!(" … ({more} lines)") } else { String::new() })
        }
    }
}

async fn session(label: &str, server_args: &[&str]) -> Result<()> {
    println!("{}", "═".repeat(72));
    println!("  {label}");
    println!("  client → spawns `{}` and talks JSON-RPC 2.0 over its stdin/stdout", std::iter::once(env!("CARGO_BIN_NAME")).chain(std::iter::once("--mcp-server")).chain(server_args.iter().copied()).collect::<Vec<_>>().join(" "));
    println!("{}\n", "═".repeat(72));
    let client = McpClient::spawn_self(server_args).await?;

    let info = client.initialize().await?;
    println!("  server: {} {} · protocol {}", info["serverInfo"]["name"], info["serverInfo"]["version"], info["protocolVersion"]);
    let tools = client.list_tools().await?;
    println!("  tools/list → {}\n", tools.iter().filter_map(|t| t["name"].as_str()).collect::<Vec<_>>().join(", "));

    let calls = [
        ("list_sources", json!({})),
        ("search_cafe", json!({ "query": "Can I bring my dog?", "top_k": 2 })),
        ("get_document", json!({ "filename": "hours_access.txt" })),
        ("get_document", json!({ "filename": "../secrets.txt" })),
        ("make_coffee", json!({})),
    ];
    for (name, args) in calls {
        let out = client.call_tool(name, args.clone()).await?;
        println!("  tools/call {name}({args}) → {}{}", if out.is_error { "ERROR " } else { "" }, summary(&out.text));
    }

    println!("\n  Wire transcript (long strings shortened):\n");
    for m in client.transcript() {
        let v: Value = serde_json::from_str(&m.body).unwrap_or(Value::String(m.body.clone()));
        println!("  {} {}", m.dir, shorten(&v));
    }
    println!();
    Ok(())
}

/// Session 3, the SDK's own client against the hand-written server: proves the raw server speaks
/// MCP correctly enough for a third-party client.
async fn sdk_client_session() -> Result<()> {
    use rmcp::{ServiceExt, model::CallToolRequestParams, transport::{ConfigureCommandExt, TokioChildProcess}};
    println!("{}", "═".repeat(72));
    println!("  3. Official SDK client (rmcp) → raw JSON-RPC server (src/mcp.rs)");
    println!("{}
", "═".repeat(72));
    let cmd = tokio::process::Command::new(std::env::current_exe()?).configure(|c| {
        c.arg("--mcp-server");
    });
    let (transport, _) = TokioChildProcess::builder(cmd).stderr(std::process::Stdio::null()).spawn()?;
    let client = ().serve(transport).await?;
    if let Some(info) = client.peer_info() {
        let v = serde_json::to_value(&*info)?;
        println!("  server: {} {} · protocol {}", v["serverInfo"]["name"], v["serverInfo"]["version"], v["protocolVersion"]);
    }
    let tools = client.list_all_tools().await?;
    println!("  tools/list → {}", tools.iter().map(|t| t.name.to_string()).collect::<Vec<_>>().join(", "));
    let mut args = serde_json::Map::new();
    args.insert("query".into(), json!("vegan pastries"));
    args.insert("top_k".into(), json!(1));
    let result = client.call_tool(CallToolRequestParams::new("search_cafe").with_arguments(args)).await?;
    let v = serde_json::to_value(&result)?;
    let hits: Value = serde_json::from_str(v["content"][0]["text"].as_str().unwrap_or("[]")).unwrap_or_default();
    println!("  tools/call search_cafe(\"vegan pastries\", top_k=1) → {} (score {:.3})", hits[0]["source"], hits[0]["score"].as_f64().unwrap_or(0.0));
    let mut bad = serde_json::Map::new();
    bad.insert("filename".into(), json!("../.env"));
    match client.call_tool(CallToolRequestParams::new("get_document").with_arguments(bad)).await {
        Ok(r) => println!("  tools/call get_document(\"../.env\") → unexpected success: {:?}", r.is_error),
        Err(e) => println!("  tools/call get_document(\"../.env\") → refused: {e}"),
    }
    client.cancel().await?;
    println!();
    Ok(())
}

async fn demo() -> Result<()> {
    println!("=== Part B: MCP — The Wandering Kettle ===\n");
    session("1. Raw JSON-RPC server (src/mcp.rs) ← hand-written client (src/mcp_client.rs)", &[]).await?;
    session("2. Official SDK server (rmcp, src/mcp_sdk.rs) ← the same client", &["--sdk"]).await?;
    sdk_client_session().await?;
    println!("Both servers answer the same client with the same tools and results: the protocol,");
    println!("not the implementation, is the contract. The SDK version needs no hand-written");
    println!("framing, dispatch, schemas or error codes.\n");
    println!("=== Part B complete ===");
    Ok(())
}
