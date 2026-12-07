---
name: flash-rag
description: "Sub-15ms local RAG engine and incremental playbook indexer for AI coding agents (Claude Code, Codex, Antigravity) using native SQLite FTS5 + BM25, with opt-in local Hybrid Search (sqlite-vec, multilingual-e5-large, and RRF). Activate with /flash-rag, 'search playbooks', 'consult knowledge base' or 'sync playbooks'."
category: knowledge
version: 2.0.0
tags: [rag, hybrid-search, fts5, sqlite, sqlite-vec, bm25, rrf, second-brain, playbooks, ai-agents, claude-code, codex, antigravity]
---

# ⚡ flash-rag (`v2.0.0`)

> **Sub-15ms Local Playbook Retrieval & Opt-In Hybrid Search for AI Coding Agents.**  
> Uses zero-dependency native SQLite FTS5 + BM25 by default, with an optional local `sqlite-vec` + `intfloat/multilingual-e5-large` + RRF hybrid engine and cross-encoder reranking.

---

## ⚡ When to Use

- **Technical Heuristics Retrieval:** Check canonical architecture rules, API contracts, DB indexing strategies, or security guardrails before writing code.
- **Sub-15ms Core Execution:** Query your knowledge base in single-digit milliseconds with zero dependencies and zero token cost.
- **Semantic Recall (`--hybrid`):** Retrieve conceptually related playbooks even when exact keywords differ.
- **Incremental Knowledge Sync:** Reindex only changed Markdown files via SHA-256 + mtime tracking.

---

## 🛑 Gate 0: Interactive Precision (Anti-Hallucination)

> [!IMPORTANT]
> **PROHIBITION OF ASSUMPTIONS:** When a user invokes `/flash-rag` generically without specifying a query, the agent MUST NOT guess or flood the prompt with massive unrelated dumps.
> Always ask clarifying questions or filter by specific domains (`--domain`) to keep context focused.

---

## 🛠️ CLI Commands & Usage

### 1. Core FTS5 Mode (Zero Dependencies)
```bash
# Sync default playbooks or a custom Markdown vault
node scripts/flash-rag.mjs sync
node scripts/flash-rag.mjs sync --path "/path/to/your/obsidian-vault"

# Search with BM25 ranking
node scripts/flash-rag.mjs search "idempotency key"
node scripts/flash-rag.mjs search "composite index" --domain "Infrastructure" --json

# Index status
node scripts/flash-rag.mjs status
```

### 2. Opt-In Local Hybrid Mode (`sqlite-vec` + RRF + Rerank)
```bash
# Install optional Python ONNX/vector dependencies once
pip install -r python/requirements-hybrid.txt

# Sync FTS5 + vector embeddings incrementally
node scripts/flash-rag.mjs sync --path ./examples/playbooks --hybrid

# Hybrid search (RRF) and optional ONNX Cross-Encoder rerank
node scripts/flash-rag.mjs search "prevent duplicate charges" --hybrid --json
node scripts/flash-rag.mjs search "isolate tenant rows" --hybrid --rerank --json
```

---

## 📋 Parameter Reference

| Parameter | Type | Default | Description |
|---|---|---|---|
| `--path` | `string` | `./examples/playbooks` | Path to the directory containing Markdown files to index. |
| `--db` | `string` | `./flash_rag.db` | Target SQLite FTS5 database file. |
| `--vec-db` | `string` | `<db_name>_vec.db` | Target `sqlite-vec` vector database file (`--hybrid`). |
| `--domain` | `string` | `null` | Filter search results by domain/category. |
| `--limit` | `int` | `3` | Maximum results returned (`1..50`). |
| `--hybrid` | `flag` | `false` | Enable local vector sync/search + RRF fusion. |
| `--rerank` | `flag` | `false` | Enable ONNX cross-encoder reranking (`--hybrid`). |
| `--json` | `flag` | `false` | Output structured JSON. |

---

## 🛡️ Guardrails

1. **Deterministic Contracts:** Prioritize explicit playbook rules and invariants over model assumptions.
2. **Trust-Boundary Protection:** Symlinks and paths escaping the configured root are never indexed; queries and `LIKE` filters are sanitized/escaped.
3. **Graceful Degradation:** If `--hybrid` is requested without Python hybrid packages installed, `flash-rag` safely falls back to FTS5.
