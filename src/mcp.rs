//! Part B, step 1: an MCP server written by hand on top of raw JSON-RPC 2.0.
//!
//! Transport: one JSON object per line on stdin/stdout (MCP's stdio transport). stdout
//! carries only protocol messages; logs go to stderr. Methods: `initialize`, `ping`,
//! `tools/list`, `tools/call`; notifications (no `id`, e.g. `notifications/initialized`)
//! get no reply. `mcp_sdk.rs` serves the same tools through the official Rust SDK.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::store::VectorStore;
use crate::tools;

/// Protocol versions this server can speak, newest first.
pub const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

// JSON-RPC 2.0 error codes.
pub const PARSE_ERROR: i32 = -32700;
pub const INVALID_REQUEST: i32 = -32600;
pub const METHOD_NOT_FOUND: i32 = -32601;
pub const INVALID_PARAMS: i32 = -32602;
pub const INTERNAL_ERROR: i32 = -32603;

#[derive(Deserialize, Debug)]
pub struct Request {
    pub jsonrpc: String,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Serialize, Debug)]
pub struct Response {
    pub jsonrpc: &'static str,
    pub id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

#[derive(Serialize, Debug)]
pub struct RpcError {
    pub code: i32,
    pub message: String,
}

impl Response {
    fn ok(id: Option<Value>, result: Value) -> Self {
        Self { jsonrpc: "2.0", id, result: Some(result), error: None }
    }

    fn err(id: Option<Value>, code: i32, message: String) -> Self {
        Self { jsonrpc: "2.0", id, result: None, error: Some(RpcError { code, message }) }
    }
}

/// A tool result: MCP wraps tool output in `content` blocks. `isError` marks a tool that
/// ran but failed (e.g. the embedding API was down), as opposed to a bad request.
fn tool_text(text: String, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
}

fn tool_schema(name: &str, desc: &str, properties: Value, required: Vec<&str>) -> Value {
    json!({
        "name": name,
        "description": desc,
        "inputSchema": { "type": "object", "properties": properties, "required": required }
    })
}

pub fn tool_list() -> Value {
    json!({
        "tools": [
            tool_schema(
                "search_cafe",
                tools::SEARCH_DESC,
                json!({
                    "query": { "type": "string", "description": "Natural-language search query" },
                    "top_k": { "type": "integer", "description": "Number of results (default 3, max 10)", "minimum": 1, "maximum": 10 }
                }),
                vec!["query"],
            ),
            tool_schema("list_sources", tools::LIST_DESC, json!({}), vec![]),
            tool_schema(
                "get_document",
                tools::GET_DESC,
                json!({ "filename": { "type": "string", "description": "Source document filename, e.g. 'menu_drinks.txt'" } }),
                vec!["filename"],
            ),
        ]
    })
}

pub struct McpServer {
    store: VectorStore,
    data_dir: String,
}

impl McpServer {
    pub async fn new(qdrant_url: &str, data_dir: &str) -> Result<Self> {
        let store = VectorStore::connect(qdrant_url).await?;
        Ok(Self { store, data_dir: data_dir.to_string() })
    }

    /// Serves JSON-RPC over stdin/stdout until stdin closes.
    pub async fn run(&self) -> Result<()> {
        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        let mut stdout = tokio::io::stdout();
        while let Some(line) = lines.next_line().await? {
            if let Some(reply) = self.handle_line(&line).await {
                stdout.write_all(reply.as_bytes()).await?;
                stdout.write_all(b"\n").await?;
                stdout.flush().await?;
            }
        }
        Ok(())
    }

    /// One incoming line → the reply line, if any (notifications and blank lines get none).
    pub async fn handle_line(&self, line: &str) -> Option<String> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let raw: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => return Some(to_line(&Response::err(None, PARSE_ERROR, format!("Parse error: {e}")))),
        };
        let id = raw.get("id").cloned().filter(|v| !v.is_null());
        let req: Request = match serde_json::from_value(raw) {
            Ok(r) => r,
            Err(e) => return Some(to_line(&Response::err(id, INVALID_REQUEST, format!("Invalid request: {e}")))),
        };
        if req.jsonrpc != "2.0" {
            return Some(to_line(&Response::err(id, INVALID_REQUEST, "Invalid request: jsonrpc must be \"2.0\"".into())));
        }
        if req.id.is_none() {
            eprintln!("[mcp] notification: {}", req.method);
            return None;
        }
        Some(to_line(&self.dispatch(req).await))
    }

    pub async fn dispatch(&self, req: Request) -> Response {
        let id = req.id.clone();
        match req.method.as_str() {
            "initialize" => Response::ok(id, initialize_result(&req.params)),
            "ping" => Response::ok(id, json!({})),
            "tools/list" => Response::ok(id, tool_list()),
            "tools/call" => self.handle_tool_call(id, &req.params).await,
            _ => Response::err(id, METHOD_NOT_FOUND, format!("Method not found: {}", req.method)),
        }
    }

    async fn handle_tool_call(&self, id: Option<Value>, params: &Value) -> Response {
        let Some(name) = params.get("name").and_then(Value::as_str) else {
            return Response::err(id, INVALID_PARAMS, "Missing required param: name".into());
        };
        let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
        if !args.is_object() {
            return Response::err(id, INVALID_PARAMS, "arguments must be a JSON object".into());
        }
        eprintln!("[mcp] tools/call {name} {args}");
        match name {
            "search_cafe" => {
                let Some(query) = args.get("query").and_then(Value::as_str).map(str::trim).filter(|q| !q.is_empty()) else {
                    return Response::err(id, INVALID_PARAMS, "Missing required param: query".into());
                };
                let top_k = match args.get("top_k") {
                    None | Some(Value::Null) => tools::clamp_top_k(None),
                    Some(v) => match v.as_u64() {
                        Some(k) => tools::clamp_top_k(Some(k)),
                        None => return Response::err(id, INVALID_PARAMS, "top_k must be a positive integer".into()),
                    },
                };
                match tools::search(&self.store, query, top_k).await {
                    Ok(items) => Response::ok(id, tool_text(serde_json::to_string_pretty(&items).unwrap_or_default(), false)),
                    Err(e) => Response::ok(id, tool_text(format!("Search failed: {e}"), true)),
                }
            }
            "list_sources" => match tools::list_sources(&self.data_dir) {
                Ok(items) => Response::ok(id, tool_text(serde_json::to_string_pretty(&items).unwrap_or_default(), false)),
                Err(e) => Response::ok(id, tool_text(format!("Failed to load docs: {e}"), true)),
            },
            "get_document" => {
                let Some(filename) = args.get("filename").and_then(Value::as_str) else {
                    return Response::err(id, INVALID_PARAMS, "Missing required param: filename".into());
                };
                match tools::get_document(&self.data_dir, filename) {
                    Ok(Ok(text)) => Response::ok(id, tool_text(text, false)),
                    Ok(Err(e)) => Response::ok(id, tool_text(e, true)),
                    Err(tools::InvalidArgs(msg)) => Response::err(id, INVALID_PARAMS, msg),
                }
            }
            _ => Response::err(id, INVALID_PARAMS, format!("Unknown tool: {name}")),
        }
    }
}

fn to_line(r: &Response) -> String {
    serde_json::to_string(r).unwrap_or_default()
}

/// Agrees on the client's protocol version when this server supports it, otherwise
/// offers its newest one (the client then decides whether to continue).
pub fn initialize_result(params: &Value) -> Value {
    let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
    let version = PROTOCOL_VERSIONS.iter().find(|v| **v == asked).copied().unwrap_or(PROTOCOL_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "wandering-kettle-mcp", "version": env!("CARGO_PKG_VERSION") },
        "instructions": "Café assistant tools for The Wandering Kettle: search_cafe, list_sources, get_document."
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn server() -> McpServer {
        // Connecting builds a gRPC client lazily, so these tests need no running Qdrant.
        McpServer::new("http://localhost:6334", "data/documents").await.unwrap()
    }

    async fn call(s: &McpServer, line: &str) -> Value {
        serde_json::from_str(&s.handle_line(line).await.expect("a reply")).unwrap()
    }

    #[tokio::test]
    async fn initialize_negotiates_the_protocol_version() {
        let s = server().await;
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}"#).await;
        assert_eq!(r["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(r["id"], 1);
        let r = call(&s, r#"{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}"#).await;
        assert_eq!(r["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);
        assert!(r["result"]["capabilities"]["tools"].is_object());
    }

    #[tokio::test]
    async fn tools_list_has_three_tools_with_schemas() {
        let s = server().await;
        let r = call(&s, r#"{"jsonrpc":"2.0","id":"a","method":"tools/list"}"#).await;
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["search_cafe", "list_sources", "get_document"]);
        assert_eq!(r["result"]["tools"][0]["inputSchema"]["required"][0], "query");
        assert_eq!(r["id"], "a", "string ids are echoed");
    }

    #[tokio::test]
    async fn protocol_errors_use_json_rpc_codes() {
        let s = server().await;
        assert_eq!(call(&s, "{not json").await["error"]["code"], PARSE_ERROR);
        assert_eq!(call(&s, r#"{"jsonrpc":"2.0","id":1}"#).await["error"]["code"], INVALID_REQUEST);
        assert_eq!(call(&s, r#"{"jsonrpc":"1.0","id":1,"method":"ping"}"#).await["error"]["code"], INVALID_REQUEST);
        assert_eq!(call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"resources/list"}"#).await["error"]["code"], METHOD_NOT_FOUND);
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delete_everything"}}"#).await;
        assert_eq!(r["error"]["code"], INVALID_PARAMS);
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_cafe","arguments":{}}}"#).await;
        assert_eq!(r["error"]["message"], "Missing required param: query");
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_cafe","arguments":{"query":"x","top_k":"many"}}}"#).await;
        assert_eq!(r["error"]["code"], INVALID_PARAMS);
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_sources","arguments":"oops"}}"#).await;
        assert_eq!(r["error"]["code"], INVALID_PARAMS);
    }

    #[tokio::test]
    async fn notifications_and_blank_lines_get_no_reply() {
        let s = server().await;
        assert!(s.handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).await.is_none());
        assert!(s.handle_line("   ").await.is_none());
        assert_eq!(call(&s, r#"{"jsonrpc":"2.0","id":7,"method":"ping"}"#).await["result"], json!({}));
    }

    #[tokio::test]
    async fn documents_are_served_and_paths_are_blocked() {
        let s = server().await;
        let r = call(&s, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_sources","arguments":{}}}"#).await;
        let list: Value = serde_json::from_str(r["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 7);
        let r = call(&s, r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_document","arguments":{"filename":"story.txt"}}}"#).await;
        assert_eq!(r["result"]["isError"], false);
        assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("Wandering Kettle"));
        let r = call(&s, r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_document","arguments":{"filename":"../secrets.txt"}}}"#).await;
        assert_eq!(r["error"]["code"], INVALID_PARAMS);
        assert!(r["error"]["message"].as_str().unwrap().starts_with("Invalid filename"));
    }
}
