use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

pub const DIMENSION: u64 = 768;
pub const MODEL: &str = "gemini-embedding-2";

const GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta";

#[derive(Serialize)]
struct EmbedRequest<'a> {
    model: &'a str,
    content: Content<'a>,
    output_dimensionality: u64,
}

#[derive(Serialize)]
struct Content<'a> {
    parts: Vec<Part<'a>>,
}

#[derive(Serialize)]
struct Part<'a> {
    text: &'a str,
}

#[derive(Serialize)]
struct BatchRequest<'a> {
    requests: Vec<EmbedRequest<'a>>,
}

#[derive(Deserialize)]
struct BatchResponse {
    embeddings: Vec<Embedding>,
}

#[derive(Deserialize)]
struct Embedding {
    values: Vec<f32>,
}

pub async fn embed(texts: &[&str]) -> Result<Vec<Vec<f32>>> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let api_key = std::env::var("GEMINI_API_KEY")
        .context("GEMINI_API_KEY not set. Get one from https://aistudio.google.com/apikey")?;

    let client = reqwest::Client::new();
    let model_path = format!("models/{MODEL}");

    let requests: Vec<EmbedRequest> = texts
        .iter()
        .map(|&t| EmbedRequest {
            model: &model_path,
            content: Content {
                parts: vec![Part { text: t }],
            },
            output_dimensionality: DIMENSION,
        })
        .collect();

    // The key goes in a header, not the URL, so it never appears in error messages or logs.
    let url = format!("{GEMINI_URL}/models/{MODEL}:batchEmbedContents");
    let body = BatchRequest { requests };

    let mut attempt = 0u64;
    let resp = loop {
        let resp = client
            .post(&url)
            .header("x-goog-api-key", &api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("Cannot connect to Gemini API: {}", e.without_url()))?;
        if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < 4 {
            attempt += 1;
            tokio::time::sleep(std::time::Duration::from_secs(3 * attempt)).await;
            continue;
        }
        break resp;
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("Gemini API returned {status}: {body}");
    }

    let parsed: BatchResponse = resp
        .json()
        .await
        .context("Failed to parse Gemini embed response")?;
    if parsed.embeddings.len() != texts.len() {
        anyhow::bail!("Gemini returned {} embeddings for {} texts", parsed.embeddings.len(), texts.len());
    }

    Ok(parsed.embeddings.into_iter().map(|e| e.values).collect())
}
