use anyhow::Result;
use qdrant_client::qdrant::{
    Condition, CreateCollectionBuilder, Distance, Filter, PointStruct, QueryPointsBuilder,
    UpsertPointsBuilder, VectorParamsBuilder,
};
use qdrant_client::{Payload, Qdrant};
use std::collections::HashMap;

use crate::documents::Document;

pub struct VectorStore {
    client: Qdrant,
}

pub struct SearchResult {
    pub score: f32,
    pub source: String,
    pub content: String,
    pub chunk_index: Option<usize>,
}

impl VectorStore {
    pub async fn connect(url: &str) -> Result<Self> {
        let client = Qdrant::from_url(url).build()?;
        Ok(Self { client })
    }

    pub async fn create_collection(&self, name: &str, dim: u64) -> Result<()> {
        let _ = self.client.delete_collection(name).await;
        self.client
            .create_collection(
                CreateCollectionBuilder::new(name)
                    .vectors_config(VectorParamsBuilder::new(dim, Distance::Cosine)),
            )
            .await?;
        Ok(())
    }

    pub async fn upsert(
        &self,
        collection: &str,
        docs: &[Document],
        embeddings: Vec<Vec<f32>>,
    ) -> Result<()> {
        let points: Vec<PointStruct> = docs
            .iter()
            .zip(embeddings)
            .enumerate()
            .map(|(i, (doc, emb))| {
                let mut json = serde_json::json!({
                    "source": doc.source,
                    "content": doc.content,
                    "doc_id": doc.id,
                });
                if let Some(idx) = doc.chunk_index {
                    json["chunk_index"] = serde_json::json!(idx);
                }
                let payload: Payload = json.try_into().unwrap();
                PointStruct::new(i as u64, emb, payload)
            })
            .collect();

        self.client
            .upsert_points(UpsertPointsBuilder::new(collection, points).wait(true))
            .await?;
        Ok(())
    }

    pub async fn search(
        &self,
        collection: &str,
        query: Vec<f32>,
        top_k: u64,
    ) -> Result<Vec<SearchResult>> {
        self.search_filtered(collection, query, top_k, None).await
    }

    /// Search restricted by metadata: only points whose `source` payload equals `source`.
    pub async fn search_filtered(
        &self,
        collection: &str,
        query: Vec<f32>,
        top_k: u64,
        source: Option<&str>,
    ) -> Result<Vec<SearchResult>> {
        let mut q = QueryPointsBuilder::new(collection)
            .query(query)
            .limit(top_k)
            .with_payload(true);
        if let Some(src) = source {
            q = q.filter(Filter::must([Condition::matches("source", src.to_string())]));
        }
        let response = self.client.query(q).await?;

        let results = response
            .result
            .into_iter()
            .map(|hit| {
                let mut payload = hit.payload;
                let source = extract_string(&mut payload, "source");
                let content = extract_string(&mut payload, "content");
                let chunk_index = extract_int(&payload, "chunk_index").map(|v| v as usize);
                SearchResult {
                    score: hit.score,
                    source,
                    content,
                    chunk_index,
                }
            })
            .collect();

        Ok(results)
    }
}

fn extract_string(
    payload: &mut HashMap<String, qdrant_client::qdrant::Value>,
    key: &str,
) -> String {
    payload
        .remove(key)
        .and_then(|v| v.kind)
        .map(|k| match k {
            qdrant_client::qdrant::value::Kind::StringValue(s) => s,
            other => format!("{:?}", other),
        })
        .unwrap_or_default()
}

fn extract_int(
    payload: &HashMap<String, qdrant_client::qdrant::Value>,
    key: &str,
) -> Option<i64> {
    payload.get(key).and_then(|v| v.kind.as_ref()).and_then(|k| match k {
        qdrant_client::qdrant::value::Kind::IntegerValue(i) => Some(*i),
        _ => None,
    })
}
