# ⚡ flash-rag (`v2.0.0`)

[![skills.sh compatible](https://img.shields.io/badge/skills.sh-compatible-6366f1?style=for-the-badge)](https://skills.sh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)
[![Zero-Dependency Core](https://img.shields.io/badge/Core-Zero--Dependency-emerald?style=for-the-badge)](#)
[![Multi-CLI](https://img.shields.io/badge/Supports-Claude_|_Codex_|_Antigravity-orange?style=for-the-badge)](#)
[![Performance](https://img.shields.io/badge/Latency-Sub--15ms_Core-crimson?style=for-the-badge)](#)

[![GitHub stars](https://img.shields.io/github/stars/Gabrielrtads/flash-rag?style=social)](https://github.com/Gabrielrtads/flash-rag/stargazers)

> **Sub-15ms Local Playbook Retrieval & Opt-In Hybrid Search for AI Coding Agents.**  
> Zero-dependency native SQLite FTS5 + BM25 core in Node.js (`node:sqlite`), with an optional 100% local vector layer (`sqlite-vec` + `intfloat/multilingual-e5-large` + Reciprocal Rank Fusion + ONNX Cross-Encoder reranking). Zero cloud APIs, zero token cost.

---

## ⚡ Why Progressive Hybrid (`FTS5 Core` + `Opt-In Local Vectors`)?

Pure keyword search misses conceptual paraphrases; pure cloud vector DBs add network latency, API bills, and miss exact identifiers. `flash-rag v2.0.0` gives AI coding agents both, **100% offline**:

| Metric / Dimension | Traditional Cloud Vector RAG | ⚡ `flash-rag` Core (Default) | 🧠 `flash-rag --hybrid` (Opt-In) |
|---|---|---|---|
| **Query Latency** | 600ms – 2,500ms (Network + API) | **4ms – 15ms** (Native `node:sqlite`) | **~40ms – 180ms** (Local ONNX + `sqlite-vec`) |
| **API / Token Cost** | Paid embeddings per query | **$0.00 (100% Local)** | **$0.00 (100% Local)** |
| **Exact Code & Symbol Match** | Fuzzy | **BM25 + Synonym Expansion** | **FTS5 + E5-Large fused via RRF** |
| **Dependencies** | Cloud SDKs + hosted DB | **Zero (Node.js >= 22)** | Optional `sqlite-vec` + `fastembed` (ONNX) |
| **Incremental Sync** | Slow full re-embedding | **SHA-256 + mtime skip** | **Incremental per-document delta** |

---

## 🧠 Architecture

```
                                       ┌──> [Claude Code]
[Markdown Vault / Playbooks]           │
   │                                   ├──> [OpenAI Codex]
   ├──> Default: FTS5 + BM25 ──────────┤
   │      (Node.js native node:sqlite) └──> [Google Antigravity]
   │
   └──> Opt-in (--hybrid): sqlite-vec + multilingual-e5-large + RRF (+ --rerank)
```

1. **Zero-Dependency Core (Default):** Uses `node:sqlite` (`WAL` mode), SHA-256 incremental change tracking, FTS5 syntax sanitization, symlink containment guards, and domain-scoped BM25 ranking.
2. **Local Hybrid Engine (`--hybrid`, Opt-In):** Adds `python/flash_rag_vec.py` using `sqlite-vec` and `fastembed` (`intfloat/multilingual-e5-large`, 1024-dim) with YAML frontmatter stripping, atomic schema migration (`vec_config`), and Reciprocal Rank Fusion (`k=60`).
3. **Cross-Encoder Reranking (`--rerank`, Opt-In):** Re-scores fused RRF candidates locally via `jinaai/jina-reranker-v2-base-multilingual` (ONNX, no PyTorch/pickle required).
4. **Graceful Degradation:** If `--hybrid` is passed on a machine without Python vector dependencies installed, `flash-rag` warns on `stderr` and falls back cleanly to native FTS5 (`mode: "fts5-fallback"`).

---

## 🚀 Quick Start

Install the agent skill via `skills.sh`:

```bash
npx skills add Gabrielrtads/flash-rag
```

### Core CLI (Zero Dependencies, Node.js >= 22)

```bash
# 1. Index playbooks or your Markdown vault
node scripts/flash-rag.mjs sync --path ./examples/playbooks
node scripts/flash-rag.mjs sync --path "/path/to/your/obsidian-vault"

# 2. Search in sub-15ms
node scripts/flash-rag.mjs search "idempotency key"
node scripts/flash-rag.mjs search "composite index" --domain "Infrastructure" --json

# 3. Check index status
node scripts/flash-rag.mjs status
```

### Optional Local Hybrid Mode (`--hybrid` / `--rerank`)

```bash
pip install -r python/requirements-hybrid.txt

# Index both FTS5 + local sqlite-vec embeddings
node scripts/flash-rag.mjs sync --path ./examples/playbooks --hybrid

# Run semantic + keyword RRF hybrid search (with optional cross-encoder rerank)
node scripts/flash-rag.mjs search "how to prevent duplicate charges" --hybrid
node scripts/flash-rag.mjs search "isolate customer rows across tenants" --hybrid --rerank --json
```

---

## 📋 Parameter Reference

| Parameter | Type | Default | Description |
|---|---|---|---|
| `--path` | `string` | `./examples/playbooks` | Path to directory containing Markdown files to index. |
| `--db` | `string` | `./flash_rag.db` | Target SQLite FTS5 database file path. |
| `--vec-db` | `string` | `<db_name>_vec.db` | Target `sqlite-vec` database path (used with `--hybrid`). |
| `--domain` | `string` | `null` | Filter search results by domain/category (LIKE-escaped). |
| `--limit` | `int` | `3` | Maximum results to return (clamped safely to `1..50`). |
| `--hybrid` | `flag` | `false` | Enable local vector indexing/search + RRF fusion. |
| `--rerank` | `flag` | `false` | Enable ONNX cross-encoder reranking over RRF candidates. |
| `--json` | `flag` | `false` | Output structured JSON for agent consumption. |

---

## 🛡️ Security & Trust Boundaries

`flash-rag v2.0.0` enforces strict local trust-boundary controls (see [SECURITY.md](SECURITY.md)):
- **Symlink & root-containment guard:** Rejects symbolic links and real paths resolving outside the indexed vault root.
- **SQL & FTS5 sanitization:** Strips control characters and FTS5 boolean operators (`AND`/`OR`/`NOT`/`NEAR`), clamps `--limit` to `1..50`, and escapes SQL `LIKE` wildcards (`%`, `_`, `\`).
- **Safe sidecar execution:** Invokes the Python hybrid worker strictly via `execFileSync` (never `shell: true`) with pinned script resolution and JSON-over-stdin for reranking.
- **No pickle / remote code execution:** Uses ONNX Runtime via `fastembed` instead of untrusted serialized pickle checkpoints.

---

## 🧪 Testing

```bash
# Node.js core + security tests
npm test

# Python hybrid vector tests (offline unit tests)
npm run test:python
```

---

## 📄 License

MIT © [Gabriel Toledo](https://github.com/Gabrielrtads)
