# 🛡️ Authentication & Security Guardrails

> **Domain:** Application Security & Multi-Tenant Isolation  
> **Source:** Infosec Tactical Playbook

---

## ⚡ Non-Negotiable Security Policies

1. **Multi-Tenant Row-Level Security (RLS):**
   - Every tenant-scoped table must include a non-nullable `tenant_id UUID`.
   - Never rely on application-level `WHERE tenant_id = ?` filters alone; enforce active PostgreSQL RLS policies checking `auth.jwt() ->> 'tenant_id'`.

2. **Session Revocation & Token Rotation:**
   - Store refresh tokens as hashed fingerprints (`SHA-256`) in database.
   - On password change or suspicious login, increment `token_version` on user row to instantly invalidate all issued JWTs.

3. **Rate Limiting:**
   - Public auth endpoints (`/login`, `/signup`, `/forgot-password`) must be rate-limited by IP + username combination (e.g., maximum 5 attempts per 15 minutes).
