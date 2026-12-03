//! Part B, step 2: the same MCP server built with the official Rust MCP SDK (`rmcp`).
//!
//! The SDK takes over what `mcp.rs` does by hand: JSON-RPC framing, the `initialize`
//! handshake and version negotiation, `tools/list` (schemas generated from the Rust
//! argument types), dispatch to the right tool, and error codes. The tools themselves
//! are the shared ones in `tools.rs`, so both servers return the same results.

use anyhow::Result;
use rmcp::{
    ErrorData as McpError, ServerHandler, ServiceExt,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig},
    schemars, tool, tool_handler, tool_router,
};
use serde::Deserialize;
use std::sync::Arc;

use crate::store::VectorStore;
use crate::tools;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct SearchArgs {
    #[schemars(description = "Natural-language search query")]
    pub query: String,
    #[schemars(description = "Number of results (default 3, max 10)")]
    pub top_k: Option<u64>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GetDocumentArgs {
    #[schemars(description = "Source document filename, e.g. 'menu_drinks.txt'")]
    pub filename: String,
}

#[derive(Clone)]
pub struct CafeServer {
    store: Arc<VectorStore>,
    data_dir: String,
    tool_router: ToolRouter<Self>,
}

fn text(t: String) -> Vec<ContentBlock> {
    vec![ContentBlock::text(t)]
}

#[tool_router]
impl CafeServer {
    pub async fn new(qdrant_url: &str, data_dir: &str) -> Result<Self> {
        Ok(Self {
            store: Arc::new(VectorStore::connect(qdrant_url).await?),
            data_dir: data_dir.to_string(),
            tool_router: Self::tool_router(),
        })
    }

    #[tool(description = "Semantic search over The Wandering Kettle café documents. Returns the most relevant text chunks for a natural-language query.")]
    async fn search_cafe(&self, Parameters(args): Parameters<SearchArgs>) -> Result<CallToolResult, McpError> {
        let query = args.query.trim();
        if query.is_empty() {
            return Err(McpError::invalid_params("Missing required param: query", None));
        }
        match tools::search(&self.store, query, tools::clamp_top_k(args.top_k)).await {
            Ok(items) => Ok(CallToolResult::success(text(serde_json::to_string_pretty(&items).unwrap_or_default()))),
            Err(e) => Ok(CallToolResult::error(text(format!("Search failed: {e}")))),
        }
    }

    #[tool(description = "List all available café source documents with their character counts.")]
    async fn list_sources(&self) -> Result<CallToolResult, McpError> {
        match tools::list_sources(&self.data_dir) {
            Ok(items) => Ok(CallToolResult::success(text(serde_json::to_string_pretty(&items).unwrap_or_default()))),
            Err(e) => Ok(CallToolResult::error(text(format!("Failed to load docs: {e}")))),
        }
    }

    #[tool(description = "Retrieve the full text content of a specific café source document by filename.")]
    async fn get_document(&self, Parameters(args): Parameters<GetDocumentArgs>) -> Result<CallToolResult, McpError> {
        match tools::get_document(&self.data_dir, &args.filename) {
            Ok(Ok(t)) => Ok(CallToolResult::success(text(t))),
            Ok(Err(e)) => Ok(CallToolResult::error(text(e))),
            Err(tools::InvalidArgs(msg)) => Err(McpError::invalid_params(msg, None)),
        }
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for CafeServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("wandering-kettle-mcp-sdk", env!("CARGO_PKG_VERSION")))
            .with_instructions("Café assistant tools for The Wandering Kettle: search_cafe, list_sources, get_document.")
    }
}

/// Serves the SDK server on stdin/stdout until the client disconnects.
pub async fn serve_stdio(qdrant_url: &str, data_dir: &str) -> Result<()> {
    let service = CafeServer::new(qdrant_url, data_dir).await?.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}
