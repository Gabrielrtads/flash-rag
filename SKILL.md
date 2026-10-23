---
name: flash-rag
description: "Sub-15ms local RAG engine and incremental playbook indexer for AI coding agents (Claude Code, Codex, Antigravity) using native SQLite FTS5 with BM25 ranking and zero token cost. Activate with /flash-rag, 'search playbooks', 'consult knowledge base' or 'sync playbooks'."
category: knowledge
version: 1.0.0
tags: [rag, fts5, sqlite, bm25, second-brain, playbooks, ai-agents, claude-code, codex, antigravity]
---

# ⚡ flash-rag (`flash-rag`)

> **Sub-15ms Local Playbook Retrieval & Incremental Indexer for AI Coding Agents.**  
> Stop wasting tokens and waiting on slow cloud Vector DBs. `flash-rag` turns any local folder of Markdown playbooks, Obsidian notes, or technical specs into an instant SQLite FTS5 searchable index with BM25 ranking — running locally in 8ms with zero API cost.

---

## ⚡ When to Use

- **Technical Heuristics Retrieval:** When an agent needs to check canonical architecture rules, API schemas, DB indexing strategies, or business invariants before writing code.
- **Instant Decision Playbooks:** Pull verified coding standards directly into context without hallucinating function signatures.
- **Sub-15ms Execution:** Query your entire knowledge base in single-digit milliseconds without internet latency or token consumption.
- **Incremental Knowledge Sync:** Reindex only newly modified Markdown files via SHA-256 hash tracking in < 1 second.

---

## 🛑 Gate 0: Interactive Precision (Anti-Hallucination)

> [!IMPORTANT]
> **PROHIBITION OF ASSUMPTIONS:** When a user invokes `/flash-rag` generically without specifying a query, the agent MUST NOT guess or flood the prompt with massive unrelated dumps.
> Always ask clarifying questions or filter by specific domains (`--domain`) to minimize context token bloat.

---

## 🛠️ CLI Commands & Usage

### 1. Search Playbooks
```bash
# General full-text search with BM25 ranking
node scripts/flash-rag.mjs search "idempotency key"

# Domain-specific filtered search
node scripts/flash-rag.mjs search "composite index" --domain "Infrastructure"

# Structured JSON output for agent consumption
node scripts/flash-rag.mjs search "row level security" --json
```

### 2. Incremental Indexer (Sync)
```bash
# Sync default playbooks folder
node scripts/flash-rag.mjs sync

# Sync custom folder (e.g., your Obsidian vault or docs folder)
node scripts/flash-rag.mjs sync --path "path/to/my-vault"
```

### 3. Index Status
```bash
node scripts/flash-rag.mjs status
```

---

## 📋 Parameter Reference

| Parameter | Type | Default | Description |
|---|---|---|---|
| `--path` | `string` | `./examples/playbooks` | Path to the directory containing Markdown files to index. |
| `--db` | `string` | `./flash_rag.db` | Target SQLite database file. |
| `--domain` | `string` | `null` | Filter search results by technical domain/category. |
| `--limit` | `int` | `3` | Maximum number of top BM25 results to return. |
| `--json` | `flag` | `false` | Output results in structured JSON format. |

---

## 🛡️ Guardrails

1. **Deterministic Contracts:** Always prioritize explicit playbook rules and invariants over generic model assumptions.
2. **Zero-Dependency Native Runtime:** Powered by Node.js native `node:sqlite` (v22+) with WAL mode enabled.
3. **Context Shield:** Queries return focused snippets and line references, preventing multi-turn prompt degradation.
