//! An MCP client: the side that Part C's LLM pipeline and Part D's ReAct agent use to call
//! the café tools.
//!
//! Two transports, same JSON-RPC messages:
//! - `spawn`: starts an MCP server as a child process and talks to it over stdin/stdout
//!   (MCP's stdio transport). Replies are matched to requests by `id`, so several tool
//!   calls can be in flight at once.
//! - `in_process`: hands the same JSON lines to an `McpServer` in this process (used by
//!   the web visualizer, which serves many browser sessions from one process).
//!
//! Every message is kept in a transcript, so a run can print the exact JSON-RPC exchange.

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;

use crate::mcp::McpServer;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

enum Transport {
    Stdio { stdin: tokio::sync::Mutex<ChildStdin>, pending: Pending, _child: Box<Child> },
    InProcess(Arc<McpServer>),
}

/// One line of the JSON-RPC exchange, as sent or received.
#[derive(Clone, Debug)]
pub struct WireMessage {
    /// "→" client to server, "←" server to client.
    pub dir: &'static str,
    pub body: String,
}

/// The result of `tools/call`: the tool's text, and whether it failed. Protocol errors
/// (unknown tool, bad arguments) are reported the same way, with `is_error` set, because
/// the caller (an LLM) should read them and correct itself.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolOutput {
    pub text: String,
    pub is_error: bool,
}

pub struct McpClient {
    transport: Transport,
    next_id: AtomicU64,
    transcript: Mutex<Vec<WireMessage>>,
    pub server_info: Mutex<Value>,
}

impl McpClient {
    /// Starts `program args…` as an MCP server and connects to it over stdio.
    pub async fn spawn(program: &std::path::Path, args: &[&str]) -> Result<Self> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("cannot start MCP server {}", program.display()))?;
        let stdin = child.stdin.take().context("server stdin")?;
        let stdout = child.stdout.take().context("server stdout")?;
        let pending: Pending = Arc::default();
        // Reader task: route each reply to the request waiting for its id.
        let routes = pending.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(id) = msg.get("id").and_then(Value::as_u64)
                    && let Some(tx) = routes.lock().unwrap().remove(&id) {
                        let _ = tx.send(msg);
                    }
            }
            // Server exited: fail everything still waiting.
            routes.lock().unwrap().clear();
        });
        Ok(Self::with(Transport::Stdio { stdin: tokio::sync::Mutex::new(stdin), pending, _child: Box::new(child) }))
    }

    /// Starts this same executable with `--mcp-server` (each part binary can act as the
    /// Part B server), so a client never depends on another binary being built.
    pub async fn spawn_self(extra: &[&str]) -> Result<Self> {
        let exe = std::env::current_exe()?;
        let mut args = vec!["--mcp-server"];
        args.extend_from_slice(extra);
        Self::spawn(&exe, &args).await
    }

    pub fn in_process(server: Arc<McpServer>) -> Self {
        Self::with(Transport::InProcess(server))
    }

    fn with(transport: Transport) -> Self {
        Self { transport, next_id: AtomicU64::new(1), transcript: Mutex::default(), server_info: Mutex::new(Value::Null) }
    }

    fn log(&self, dir: &'static str, body: &str) {
        self.transcript.lock().unwrap().push(WireMessage { dir, body: body.to_string() });
    }

    /// Everything sent and received so far.
    pub fn transcript(&self) -> Vec<WireMessage> {
        self.transcript.lock().unwrap().clone()
    }

    /// Sends one JSON-RPC request; `Ok(result)` or `Err(error object)`.
    pub async fn request(&self, method: &str, params: Value) -> Result<Result<Value, Value>> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
        self.log("→", &line);
        let reply: Value = match &self.transport {
            Transport::InProcess(server) => {
                let out = server.handle_line(&line).await.ok_or_else(|| anyhow!("no reply to {method}"))?;
                serde_json::from_str(&out)?
            }
            Transport::Stdio { stdin, pending, .. } => {
                let (tx, rx) = oneshot::channel();
                pending.lock().unwrap().insert(id, tx);
                {
                    let mut w = stdin.lock().await;
                    w.write_all(line.as_bytes()).await?;
                    w.write_all(b"\n").await?;
                    w.flush().await?;
                }
                tokio::time::timeout(std::time::Duration::from_secs(60), rx)
                    .await
                    .map_err(|_| anyhow!("MCP server did not answer {method} within 60 s"))?
                    .map_err(|_| anyhow!("MCP server closed the connection"))?
            }
        };
        self.log("←", &reply.to_string());
        Ok(match reply.get("error") {
            Some(e) => Err(e.clone()),
            None => Ok(reply.get("result").cloned().unwrap_or(Value::Null)),
        })
    }

    /// Sends a notification (no id, no reply).
    pub async fn notify(&self, method: &str) -> Result<()> {
        let line = json!({ "jsonrpc": "2.0", "method": method }).to_string();
        self.log("→", &line);
        match &self.transport {
            Transport::InProcess(server) => {
                server.handle_line(&line).await;
            }
            Transport::Stdio { stdin, .. } => {
                let mut w = stdin.lock().await;
                w.write_all(line.as_bytes()).await?;
                w.write_all(b"\n").await?;
                w.flush().await?;
            }
        }
        Ok(())
    }

    /// The MCP handshake: `initialize`, then `notifications/initialized`.
    pub async fn initialize(&self) -> Result<Value> {
        let result = self
            .request("initialize", json!({
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "wandering-kettle-client", "version": env!("CARGO_PKG_VERSION") }
            }))
            .await?
            .map_err(|e| anyhow!("initialize failed: {e}"))?;
        self.notify("notifications/initialized").await?;
        *self.server_info.lock().unwrap() = result.clone();
        Ok(result)
    }

    /// `tools/list`: the tools with their JSON Schemas.
    pub async fn list_tools(&self) -> Result<Vec<Value>> {
        let result = self.request("tools/list", json!({})).await?.map_err(|e| anyhow!("tools/list failed: {e}"))?;
        match result.get("tools").and_then(Value::as_array) {
            Some(t) => Ok(t.clone()),
            None => bail!("tools/list returned no tools"),
        }
    }

    /// `tools/call`. Only transport failures are `Err`; tool and argument errors come
    /// back as text with `is_error`, so an LLM can read them.
    pub async fn call_tool(&self, name: &str, arguments: Value) -> Result<ToolOutput> {
        Ok(match self.request("tools/call", json!({ "name": name, "arguments": arguments })).await? {
            Ok(result) => {
                let text = result["content"]
                    .as_array()
                    .map(|blocks| blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"))
                    .unwrap_or_default();
                ToolOutput { text, is_error: result["isError"].as_bool().unwrap_or(false) }
            }
            Err(e) => ToolOutput {
                text: format!("Error {}: {}", e["code"], e["message"].as_str().unwrap_or("unknown error")),
                is_error: true,
            },
        })
    }
}

/// Converts an MCP tool (name, description, inputSchema) into the function definition
/// format the Groq/OpenAI chat API expects, so the LLM sees exactly what the server offers.
pub fn to_llm_tool(tool: &Value) -> crate::llm::ToolDef {
    crate::llm::ToolDef {
        tool_type: "function".into(),
        function: crate::llm::FunctionDef {
            name: tool["name"].as_str().unwrap_or_default().to_string(),
            description: tool["description"].as_str().unwrap_or_default().to_string(),
            parameters: tool.get("inputSchema").cloned().unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
        },
    }
}

/// If the process was started with `--mcp-server` (or `--mcp-server --sdk`), serves MCP
/// on stdio and returns `true`; the binary should then exit. Lets every part binary act as
/// the Part B server for its own client.
pub async fn serve_if_requested(qdrant_url: &str, data_dir: &str) -> Result<bool> {
    let args: Vec<String> = std::env::args().collect();
    if !args.iter().any(|a| a == "--mcp-server") {
        return Ok(false);
    }
    if args.iter().any(|a| a == "--sdk") {
        crate::mcp_sdk::serve_stdio(qdrant_url, data_dir).await?;
    } else {
        McpServer::new(qdrant_url, data_dir).await?.run().await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn client() -> McpClient {
        let server = McpServer::new("http://localhost:6334", "data/documents").await.unwrap();
        McpClient::in_process(Arc::new(server))
    }

    #[tokio::test]
    async fn handshake_lists_tools_and_converts_them_for_the_llm() {
        let c = client().await;
        let info = c.initialize().await.unwrap();
        assert_eq!(info["protocolVersion"], "2025-06-18");
        let tools = c.list_tools().await.unwrap();
        let defs: Vec<_> = tools.iter().map(to_llm_tool).collect();
        assert_eq!(defs.len(), 3);
        assert_eq!(defs[2].function.name, "get_document");
        assert_eq!(defs[2].function.parameters["required"][0], "filename");
        // initialize, the notification, tools/list: 2 requests + 2 replies + 1 notification
        assert_eq!(c.transcript().len(), 5);
    }

    #[tokio::test]
    async fn tool_errors_come_back_as_readable_text() {
        let c = client().await;
        let out = c.call_tool("get_document", json!({ "filename": "../../.env" })).await.unwrap();
        assert!(out.is_error);
        assert!(out.text.contains("Invalid filename"), "{}", out.text);
        let out = c.call_tool("order_pizza", json!({})).await.unwrap();
        assert!(out.is_error && out.text.contains("Unknown tool"));
        let out = c.call_tool("get_document", json!({ "filename": "hours_access.txt" })).await.unwrap();
        assert!(!out.is_error && out.text.contains("WHEN WE ARE OPEN"));
    }
}
