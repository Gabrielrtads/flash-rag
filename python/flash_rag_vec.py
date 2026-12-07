#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Optional local Hybrid Search vector engine (sqlite-vec + fastembed ONNX) for flash-rag."""

from __future__ import annotations

import argparse
from contextlib import closing
import json
import re
import sqlite3
import struct
import sys
import time
from pathlib import Path
from typing import Any

try:
    import sqlite_vec
except ImportError:  # pragma: no cover - handled cleanly at CLI boundary
    sqlite_vec = None

MODEL_NAME = "intfloat/multilingual-e5-large"
EMBED_DIM = 1024
RERANKER_MODEL = "jinaai/jina-reranker-v2-base-multilingual"
MAX_LIMIT = 50
MAX_STDIN_BYTES = 4 * 1024 * 1024

_MODEL_CACHE = None
_RERANKER_CACHE = None

_FRONTMATTER_RE = re.compile(
    r"\A\ufeff?[ \t]*---[ \t]*\r?\n(?:.*?\r?\n)?---[ \t]*(?:\r?\n|\Z)",
    re.DOTALL,
)


def clamp_limit(value: int, default: int = 5) -> int:
    try:
        n = int(value)
    except (TypeError, ValueError):
        return default
    return max(1, min(MAX_LIMIT, n))


def strip_frontmatter(text: str) -> str:
    """Remove leading YAML frontmatter (--- ... ---) while keeping body dividers intact."""
    if not text:
        return ""
    return _FRONTMATTER_RE.sub("", text, count=1).strip()


def build_passage_text(title: str, domain: str, body: str) -> str:
    """Build E5-formatted passage text ('passage: ...') with frontmatter stripped."""
    clean_body = strip_frontmatter(body or "")[:2400]
    parts = [f"passage: {(title or '').strip()}"]
    if (domain or "").strip():
        parts.append(f"Domain: {domain.strip()}")
    if clean_body:
        parts.append(clean_body)
    return "\n".join(parts)


def get_embedding_model():
    global _MODEL_CACHE
    if _MODEL_CACHE is None:
        from fastembed import TextEmbedding

        _MODEL_CACHE = TextEmbedding(model_name=MODEL_NAME)
    return _MODEL_CACHE


def get_reranker():
    global _RERANKER_CACHE
    if _RERANKER_CACHE is None:
        from fastembed.rerank.cross_encoder import TextCrossEncoder

        _RERANKER_CACHE = TextCrossEncoder(model_name=RERANKER_MODEL)
    return _RERANKER_CACHE


def serialize_f32(vec) -> bytes:
    return struct.pack(f"{len(vec)}f", *vec)


def _schema_matches(conn: sqlite3.Connection) -> bool:
    tables = {
        r[0]
        for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('vec_playbooks', 'vec_meta', 'vec_config')"
        ).fetchall()
    }
    if not {"vec_playbooks", "vec_meta", "vec_config"}.issubset(tables):
        return False
    cfg = dict(conn.execute("SELECT key, value FROM vec_config").fetchall())
    return cfg.get("model_name") == MODEL_NAME and cfg.get("embed_dim") == str(EMBED_DIM)


def _ensure_vec_schema(conn: sqlite3.Connection) -> None:
    """Ensure vec tables exist and atomically rebuild when model or dimension changes."""
    conn.execute("BEGIN IMMEDIATE;")
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS vec_config (
                key TEXT PRIMARY KEY,
                value TEXT
            );
            """
        )
        cfg = dict(conn.execute("SELECT key, value FROM vec_config").fetchall())
        stored_model = cfg.get("model_name")
        stored_dim = cfg.get("embed_dim")

        has_vec_tables = (
            conn.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('vec_playbooks', 'vec_meta')"
            ).fetchone()[0]
            > 0
        )

        needs_migration = stored_model != MODEL_NAME or stored_dim != str(EMBED_DIM)
        if needs_migration and has_vec_tables:
            conn.execute("DROP TABLE IF EXISTS vec_playbooks;")
            conn.execute("DROP TABLE IF EXISTS vec_meta;")

        conn.execute(
            f"CREATE VIRTUAL TABLE IF NOT EXISTS vec_playbooks USING vec0(embedding float[{EMBED_DIM}]);"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS vec_meta (
                rowid INTEGER PRIMARY KEY AUTOINCREMENT,
                filepath TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                domain TEXT NOT NULL,
                content_hash TEXT NOT NULL
            );
            """
        )
        if needs_migration:
            conn.execute(
                "INSERT OR REPLACE INTO vec_config(key, value) VALUES ('model_name', ?)",
                (MODEL_NAME,),
            )
            conn.execute(
                "INSERT OR REPLACE INTO vec_config(key, value) VALUES ('embed_dim', ?)",
                (str(EMBED_DIM),),
            )
        conn.execute("COMMIT;")
    except Exception:
        try:
            conn.execute("ROLLBACK;")
        except sqlite3.Error:
            pass
        raise


def _connect_vec(vec_db_path: Path, allow_migrate: bool = True) -> sqlite3.Connection:
    if sqlite_vec is None:
        raise RuntimeError("sqlite_vec package is not installed.")
    vec_db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(vec_db_path), timeout=5.0)
    try:
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
        conn.execute("PRAGMA journal_mode=WAL;")
        if allow_migrate:
            _ensure_vec_schema(conn)
        return conn
    except Exception:
        conn.close()
        raise


def sync_vectors(
    fts_db_path: Path, vec_db_path: Path, batch_size: int = 32
) -> dict[str, Any]:
    """Incrementally sync embeddings from flash-rag's FTS5 database."""
    if not fts_db_path.exists():
        raise FileNotFoundError(f"FTS5 database not found: {fts_db_path}")

    t0 = time.perf_counter()
    with closing(sqlite3.connect(str(fts_db_path), timeout=5.0)) as fts_conn:
        rows = fts_conn.execute(
            """
            SELECT m.filepath, m.title, m.domain, m.hash, f.content
            FROM meta_index m
            JOIN playbooks_fts f ON f.filepath = m.filepath
            """
        ).fetchall()

    with closing(_connect_vec(vec_db_path, allow_migrate=True)) as vec_conn:
        existing = {
            r[0]: (r[1], r[2])
            for r in vec_conn.execute(
                "SELECT filepath, rowid, content_hash FROM vec_meta"
            ).fetchall()
        }

        current_paths = {r[0] for r in rows}
        deleted = 0
        for old_path, (rid, _) in list(existing.items()):
            if old_path not in current_paths:
                vec_conn.execute("DELETE FROM vec_playbooks WHERE rowid = ?", (rid,))
                vec_conn.execute("DELETE FROM vec_meta WHERE rowid = ?", (rid,))
                deleted += 1
        if deleted:
            vec_conn.commit()

        to_embed = []
        unchanged = 0
        for filepath, title, domain, content_hash, body in rows:
            h_str = str(content_hash or "")
            if filepath in existing and existing[filepath][1] == h_str:
                unchanged += 1
                continue
            passage = build_passage_text(title or "", domain or "", body or "")
            to_embed.append((filepath, title or "", domain or "", h_str, passage))

        added = 0
        updated = 0
        if to_embed:
            model = get_embedding_model()
            for i in range(0, len(to_embed), batch_size):
                batch = to_embed[i : i + batch_size]
                passages = [txt for _, _, _, _, txt in batch]
                embeddings = list(model.embed(passages))
                with vec_conn:
                    for (filepath, title, domain, h_str, _), emb in zip(batch, embeddings):
                        blob = serialize_f32(emb)
                        if filepath in existing:
                            rid = existing[filepath][0]
                            vec_conn.execute("DELETE FROM vec_playbooks WHERE rowid = ?", (rid,))
                            vec_conn.execute(
                                "UPDATE vec_meta SET title=?, domain=?, content_hash=? WHERE rowid=?",
                                (title, domain, h_str, rid),
                            )
                            vec_conn.execute(
                                "INSERT INTO vec_playbooks(rowid, embedding) VALUES (?, ?)",
                                (rid, blob),
                            )
                            updated += 1
                        else:
                            cur = vec_conn.execute(
                                "INSERT INTO vec_meta(filepath, title, domain, content_hash) VALUES (?, ?, ?, ?)",
                                (filepath, title, domain, h_str),
                            )
                            rid = cur.lastrowid
                            vec_conn.execute(
                                "INSERT INTO vec_playbooks(rowid, embedding) VALUES (?, ?)",
                                (rid, blob),
                            )
                            added += 1

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "added": added,
        "updated": updated,
        "unchanged": unchanged,
        "deleted": deleted,
        "total": len(rows),
        "elapsed_ms": elapsed_ms,
        "model": MODEL_NAME,
    }


def search_vectors(
    query: str,
    vec_db_path: Path,
    fts_db_path: Path,
    domain: str | None = None,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """Semantic nearest-neighbor search using sqlite-vec."""
    safe_limit = clamp_limit(limit, 20)
    if not vec_db_path.exists():
        return []

    with closing(_connect_vec(vec_db_path, allow_migrate=False)) as vec_conn:
        if not _schema_matches(vec_conn):
            print(
                "[flash-rag] Vector index outdated or incompatible; run sync --hybrid.",
                file=sys.stderr,
            )
            return []

        total_indexed = vec_conn.execute("SELECT COUNT(*) FROM vec_meta").fetchone()[0]
        if total_indexed == 0:
            return []

        model = get_embedding_model()
        q_emb = next(model.embed([f"query: {query}"]))
        q_blob = serialize_f32(q_emb)

        if domain:
            k = min(4096, max(safe_limit, min(total_indexed, max(safe_limit * 20, 250))))
        else:
            k = min(4096, safe_limit)

        rows = vec_conn.execute(
            """
            SELECT m.filepath, m.title, m.domain, v.distance
            FROM vec_playbooks v
            JOIN vec_meta m ON m.rowid = v.rowid
            WHERE v.embedding MATCH ? AND k = ?
            ORDER BY v.distance
            """,
            (q_blob, k),
        ).fetchall()

    domain_low = domain.strip().lower() if domain else None
    filtered = []
    for filepath, title, dom, dist in rows:
        if domain_low:
            dom_low = (dom or "").lower()
            if dom_low != domain_low and domain_low not in dom_low:
                continue
        filtered.append((filepath, title, dom, dist))
        if len(filtered) >= safe_limit:
            break

    snippet_map: dict[str, str] = {}
    if filtered and fts_db_path.exists():
        with closing(sqlite3.connect(str(fts_db_path), timeout=5.0)) as fts_conn:
            for filepath, _, _, _ in filtered:
                row = fts_conn.execute(
                    "SELECT substr(content, 1, 800) FROM playbooks_fts WHERE filepath = ?",
                    (filepath,),
                ).fetchone()
                if row and row[0]:
                    snippet_map[filepath] = strip_frontmatter(row[0])[:320]

    return [
        {
            "title": title,
            "domain": dom,
            "filepath": filepath,
            "snippet": snippet_map.get(filepath, ""),
            "vector_score": round(-float(dist), 4),
        }
        for filepath, title, dom, dist in filtered
    ]


def reciprocal_rank_fusion(
    fts_results: list[dict[str, Any]],
    vec_results: list[dict[str, Any]],
    k: int = 60,
    limit: int = 5,
    fts_weight: float = 1.0,
    vec_weight: float = 1.0,
) -> list[dict[str, Any]]:
    """Fuse FTS5 and Vector rankings using weighted Reciprocal Rank Fusion."""
    safe_limit = clamp_limit(limit, 5)
    scores: dict[str, float] = {}
    items: dict[str, dict[str, Any]] = {}

    for weight, list_items in ((fts_weight, fts_results), (vec_weight, vec_results)):
        seen: set[str] = set()
        rank = 0
        for item in list_items:
            key = item.get("filepath") or item.get("title", "")
            if not key or key in seen:
                continue
            seen.add(key)
            rank += 1
            scores[key] = scores.get(key, 0.0) + weight / (k + rank)
            if key not in items:
                items[key] = item

    ranked_keys = sorted(scores.keys(), key=lambda key: scores[key], reverse=True)[:safe_limit]
    fused = []
    for key in ranked_keys:
        entry = dict(items[key])
        entry["rrf_score"] = round(scores[key], 6)
        fused.append(entry)
    return fused


def rerank_results(
    query: str,
    candidates: list[dict[str, Any]],
    limit: int = 5,
) -> list[dict[str, Any]]:
    """Re-score fused candidates with local ONNX Cross-Encoder."""
    safe_limit = clamp_limit(limit, 5)
    if not candidates:
        return []

    docs = []
    for item in candidates:
        title = str(item.get("title") or "").strip()
        dom = str(item.get("domain") or "").strip()
        snippet = strip_frontmatter(str(item.get("snippet") or ""))
        docs.append(f"{title} | {dom} | {snippet}")

    reranker = get_reranker()
    scores = list(reranker.rerank(query, docs))
    ranked = []
    for item, score in zip(candidates, scores):
        entry = dict(item)
        entry["rerank_score"] = round(float(score), 6)
        ranked.append(entry)

    ranked.sort(key=lambda x: x["rerank_score"], reverse=True)
    return ranked[:safe_limit]


def get_vec_status(vec_db_path: Path) -> dict[str, Any]:
    if not vec_db_path.exists():
        return {"exists": False, "totalVectors": 0, "model": MODEL_NAME, "embedDim": EMBED_DIM}
    with closing(_connect_vec(vec_db_path, allow_migrate=False)) as conn:
        compatible = _schema_matches(conn)
        total = (
            conn.execute("SELECT COUNT(*) FROM vec_meta").fetchone()[0]
            if compatible
            else 0
        )
        return {
            "exists": True,
            "compatible": compatible,
            "totalVectors": total,
            "model": MODEL_NAME,
            "embedDim": EMBED_DIM,
            "vecDbPath": str(vec_db_path),
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="flash-rag optional local vector engine")
    sub = parser.add_subparsers(dest="command", required=True)

    p_sync = sub.add_parser("sync")
    p_sync.add_argument("--db", required=True)
    p_sync.add_argument("--vec-db", required=True)

    p_search = sub.add_parser("search")
    p_search.add_argument("--db", required=True)
    p_search.add_argument("--vec-db", required=True)
    p_search.add_argument("--query", required=True)
    p_search.add_argument("--domain", default=None)
    p_search.add_argument("--limit", type=int, default=20)

    p_rerank = sub.add_parser("rerank")
    p_rerank.add_argument("--limit", type=int, default=5)

    p_status = sub.add_parser("status")
    p_status.add_argument("--vec-db", required=True)

    args = parser.parse_args(argv)

    try:
        if args.command == "sync":
            res = sync_vectors(Path(args.db), Path(args.vec_db))
            print(json.dumps(res, ensure_ascii=False))
        elif args.command == "search":
            results = search_vectors(
                args.query,
                Path(args.vec_db),
                Path(args.db),
                domain=args.domain,
                limit=args.limit,
            )
            print(json.dumps({"results": results}, ensure_ascii=False))
        elif args.command == "rerank":
            raw = sys.stdin.read(MAX_STDIN_BYTES)
            payload = json.loads(raw or "{}")
            ranked = rerank_results(
                str(payload.get("query") or ""),
                list(payload.get("candidates") or []),
                limit=args.limit,
            )
            print(json.dumps({"results": ranked}, ensure_ascii=False))
        elif args.command == "status":
            print(json.dumps(get_vec_status(Path(args.vec_db)), ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
