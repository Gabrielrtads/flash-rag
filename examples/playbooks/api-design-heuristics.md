# 🌐 API Design Heuristics & Canonical Contracts

> **Domain:** Backend Architecture & Network Contracts  
> **Source:** Systems Architecture Playbook

---

## ⚡ Core Rules & Invariants

1. **Idempotency Keys:**
   - Any mutating endpoint (`POST /checkout`, `POST /charges`, `POST /transfers`) MUST accept an `Idempotency-Key` HTTP header (UUIDv4).
   - Before executing a financial or state mutation, query the deduplication ledger. If the key exists, return the cached response with `X-Cache: HIT`.

2. **Standard Error Schema:**
   - Never return raw database errors or stack traces to clients.
   - All HTTP `4xx` and `5xx` responses must conform to:
   ```json
   {
     "error": {
       "code": "INSUFFICIENT_FUNDS",
       "message": "User balance is lower than transaction total.",
       "details": {},
       "timestamp": "2026-10-23T12:00:00Z"
     }
   }
   ```

3. **Pagination Standard:**
   - Prefer cursor-based pagination over offset-based pagination (`limit` + `cursor`) for tables with high insertion volume.
