#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Offline unit tests for flash_rag_vec (sqlite-vec + E5 passage + RRF + rerank)."""

from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

PYTHON_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(PYTHON_DIR))

import flash_rag_vec as vec


class FakeEmbeddingModel:
    """Deterministic unit embeddings without network or ONNX runtime dependency."""

    def embed(self, texts):
        for txt in texts:
            low = txt.lower()
            base = [0.0] * vec.EMBED_DIM
            if "idempotency" in low or "duplicate" in low:
                base[0] = 1.0
            elif "tenant" in low or "rls" in low:
                base[1] = 1.0
            else:
                base[2] = 1.0
            yield base


def _seed_fts_db(fts_path: Path, docs: list[tuple[str, str, str, str, str]]) -> None:
    conn = sqlite3.connect(str(fts_path))
    conn.execute(
        """
        CREATE TABLE meta_index (
            filepath TEXT PRIMARY KEY,
            hash TEXT NOT NULL,
            mtime INTEGER NOT NULL,
            title TEXT NOT NULL,
            domain TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE playbooks_fts USING fts5(
            title, domain, content, filepath UNINDEXED, tokenize = 'unicode61'
        );
        """
    )
    for filepath, title, domain, h, body in docs:
        conn.execute(
            "INSERT INTO meta_index(filepath, hash, mtime, title, domain, updated_at) VALUES (?, ?, 1, ?, ?, '2026-12-07')",
            (filepath, h, title, domain),
        )
        conn.execute(
            "INSERT INTO playbooks_fts(title, domain, content, filepath) VALUES (?, ?, ?, ?)",
            (title, domain, body, filepath),
        )
    conn.commit()
    conn.close()


class TestFlashRagVec(unittest.TestCase):
    def test_strip_frontmatter_and_build_passage_text(self):
        md = "---\ntitle: Auth\ndomain: Security\n---\n\n# Guardrails\nUse RLS.\n---\nDivider stays"
        stripped = vec.strip_frontmatter(md)
        self.assertTrue(stripped.startswith("# Guardrails"))
        self.assertIn("Divider stays", stripped)

        passage = vec.build_passage_text("Auth", "Security", md)
        self.assertTrue(passage.startswith("passage: Auth"))
        self.assertIn("Domain: Security", passage)
        self.assertNotIn("title: Auth", passage)

    def test_schema_auto_migration_and_incompatible_search_guard(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            vec_db = Path(tmpdir) / "vec.db"
            fts_db = Path(tmpdir) / "fts.db"
            _seed_fts_db(fts_db, [])

            # Legacy DB with old model metadata
            conn = vec._connect_vec(vec_db, allow_migrate=False)
            conn.execute("CREATE TABLE vec_config (key TEXT PRIMARY KEY, value TEXT);")
            conn.execute("INSERT INTO vec_config VALUES ('model_name', 'old-model');")
            conn.execute("INSERT INTO vec_config VALUES ('embed_dim', '384');")
            conn.execute("CREATE TABLE vec_playbooks (id INTEGER PRIMARY KEY);")
            conn.execute("CREATE TABLE vec_meta (rowid INTEGER PRIMARY KEY, filepath TEXT, title TEXT, domain TEXT, content_hash TEXT);")
            conn.execute("INSERT INTO vec_meta VALUES (1, 'a.md', 'A', 'Backend', 'h1');")
            conn.commit()
            conn.close()

            # Read-only search must NOT drop tables on mismatch
            res = vec.search_vectors("test", vec_db, fts_db)
            self.assertEqual(res, [])
            check_conn = sqlite3.connect(str(vec_db))
            self.assertEqual(check_conn.execute("SELECT COUNT(*) FROM vec_meta").fetchone()[0], 1)
            check_conn.close()

            # Write-mode connection atomically migrates to MODEL_NAME / EMBED_DIM
            migrated = vec._connect_vec(vec_db, allow_migrate=True)
            cfg = dict(migrated.execute("SELECT key, value FROM vec_config").fetchall())
            migrated.close()
            self.assertEqual(cfg["model_name"], vec.MODEL_NAME)
            self.assertEqual(cfg["embed_dim"], str(vec.EMBED_DIM))

    @patch.object(vec, "get_embedding_model", return_value=FakeEmbeddingModel())
    def test_incremental_sync_and_domain_filtered_search(self, _mock_model):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            fts_db = tmp / "flash.db"
            vec_db = tmp / "flash_vec.db"

            _seed_fts_db(
                fts_db,
                [
                    ("api.md", "API Design", "Backend", "h1", "Use idempotency key."),
                    ("auth.md", "Auth Security", "Security", "h2", "Enforce tenant RLS."),
                    ("db.md", "DB Indexing", "Infrastructure", "h3", "Composite index rules."),
                ],
            )

            s1 = vec.sync_vectors(fts_db, vec_db)
            self.assertEqual((s1["added"], s1["updated"], s1["unchanged"], s1["deleted"]), (3, 0, 0, 0))

            s2 = vec.sync_vectors(fts_db, vec_db)
            self.assertEqual((s2["added"], s2["updated"], s2["unchanged"], s2["deleted"]), (0, 0, 3, 0))

            # Update one doc and delete one doc
            conn = sqlite3.connect(str(fts_db))
            conn.execute("UPDATE meta_index SET hash='h2_v2' WHERE filepath='auth.md'")
            conn.execute("DELETE FROM meta_index WHERE filepath='db.md'")
            conn.commit()
            conn.close()

            s3 = vec.sync_vectors(fts_db, vec_db)
            self.assertEqual((s3["added"], s3["updated"], s3["unchanged"], s3["deleted"]), (0, 1, 1, 1))

            hits = vec.search_vectors("prevent duplicate retry", vec_db, fts_db, domain="Backend", limit=5)
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["filepath"], "api.md")

    def test_reciprocal_rank_fusion_and_rerank_results(self):
        fts = [{"filepath": "a.md", "title": "A"}, {"filepath": "b.md", "title": "B"}]
        v = [{"filepath": "b.md", "title": "B"}, {"filepath": "c.md", "title": "C"}]
        fused = vec.reciprocal_rank_fusion(fts, v, limit=2)
        self.assertEqual(fused[0]["filepath"], "b.md")
        self.assertEqual(len(fused), 2)

        class FakeReranker:
            def rerank(self, _q, docs):
                return [0.15 if "A" in d else 0.92 for d in docs]

        with patch.object(vec, "get_reranker", return_value=FakeReranker()):
            ranked = vec.rerank_results(
                "query",
                [
                    {"filepath": "a.md", "title": "A", "domain": "D", "snippet": "text A"},
                    {"filepath": "b.md", "title": "B", "domain": "D", "snippet": "text B"},
                ],
                limit=2,
            )
        self.assertEqual(ranked[0]["filepath"], "b.md")
        self.assertGreater(ranked[0]["rerank_score"], ranked[1]["rerank_score"])


if __name__ == "__main__":
    unittest.main()
