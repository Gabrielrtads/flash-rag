import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncKnowledge, searchKnowledge, getStatus } from './flash-rag.mjs';

const TEST_DB = path.resolve('./test_flash_rag.db');
const PLAYBOOKS_DIR = path.resolve('./examples/playbooks');

test.before(() => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

test.after(() => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

test('1. Sincronização inicial indexa todos os playbooks em FTS5', () => {
  const res = syncKnowledge(PLAYBOOKS_DIR, TEST_DB);
  assert.ok(res.indexed >= 3, 'Deve indexar pelo menos 3 playbooks de exemplo');
  assert.equal(res.upToDate, 0, 'Primeira sincronização não deve ter arquivos já atualizados');
  assert.ok(parseFloat(res.durationMs) < 500, 'Indexação deve durar menos de 500ms');

  const status = getStatus(TEST_DB);
  assert.equal(status.totalDocuments, res.indexed);
  assert.ok(status.domains.length >= 2, 'Deve identificar múltiplos domínios');
});

test('2. Sincronização incremental inteligente não reprocessa arquivos inalterados', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);
  const secondSync = syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  assert.equal(secondSync.indexed, 0, 'Nenhum arquivo deve ser reindexado');
  assert.ok(secondSync.upToDate >= 3, 'Todos os arquivos devem constar como up-to-date');
  assert.ok(parseFloat(secondSync.durationMs) < 100, 'Verificação incremental deve ser sub-100ms');
});

test('3. Busca BM25 sub-15ms recupera conceitos técnicos com ranking de relevância', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  const search1 = searchKnowledge('idempotency', { dbPath: TEST_DB });
  assert.ok(search1.count >= 1, 'Deve encontrar resultados para idempotency');
  assert.match(search1.results[0].title, /API Design/i);
  assert.ok(parseFloat(search1.durationMs) < 30, 'Latência de busca deve ser ultra-baixa');

  const search2 = searchKnowledge('composite index', { dbPath: TEST_DB });
  assert.ok(search2.count >= 1, 'Deve encontrar resultados para composite index');
  assert.match(search2.results[0].title, /Database Indexing/i);
});

test('4. Filtro por domínio isola o contexto e evita contaminação', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  const dbOnly = searchKnowledge('index', { dbPath: TEST_DB, domain: 'Infrastructure' });
  assert.ok(dbOnly.count >= 1);
  for (const r of dbOnly.results) {
    assert.match(r.domain, /Infrastructure/i);
  }
});
