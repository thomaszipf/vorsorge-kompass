# Vorsorge-Kompass

Planning and proof of occupational health checks (Arbeitsmedizinische Vorsorge) under
the German ArbMedVV and AMR 2.1.

- **Forward:** from the activities and exposures of each employee, the app calculates
  which check is due, of which kind and by which date. It blocks an employee whose
  mandatory check is missing (§ 4 (2) ArbMedVV).
- **Backward:** each offer, check and correction goes into an append-only,
  hash-chained audit log. `GET /api/audit/verify` checks the chain and replays the data.
- The employer side holds no medical findings, only the certificate data that
  § 6 (3) ArbMedVV allows.

Roles: `admin`, `hr`, `physician`, `auditor`. UI language: German. Code: English.

## Start (one command)

```sh
docker compose up --build        # or: podman compose up --build
```

Open http://localhost:8080. Demo users: `admin`, `hr`, `doc`, `audit`.
Password: `demo1234!`. All demo data is fictional.

## Tests

| Suite | Command | Status of this package |
|---|---|---|
| Backend (`node:test`, real Postgres) | `scripts/test-db.sh up && (cd backend && npm ci && npm test); scripts/test-db.sh down` | 177 / 177 |
| End to end (Playwright in a container, own throwaway stack) | `scripts/e2e.sh` | 30 / 30 |
| Rule catalog | `node catalog/check.mjs` | OK |

The test scripts use Podman. With Docker, replace `podman` with `docker`.

## Layout

| Path | Content |
|---|---|
| `backend/` | Node 22, Fastify 5, `pg`. Rules engine: `src/rules.js` (pure function). Migrations: `migrations/` |
| `frontend/` | Static HTML, CSS and ES modules, no build step. Served by the backend |
| `catalog/` | Rule data: 31 occasions with legal sources, demo seed, validator |
| `e2e/` | Playwright tests |
| `docs/SPEC.md` | Contract: architecture, data model, rules, API |
| `docs/COMPLIANCE.md` | Legal mapping and open points (draft, not legal advice) |

## Configuration

| Env | Meaning |
|---|---|
| `DATABASE_URL` | Postgres 15 or later |
| `SESSION_SECRET` | Signs the session cookie. Set a long random value |
| `SEED_DEMO` | `true` creates the demo users and employees. **Do not set it for real data** |
| `COOKIE_SECURE` | `true` behind HTTPS |
| `TZ` | `Europe/Berlin` |

## Azure

The image is a standard OCI image (port 8080, `GET /api/health`). A simple setup:

1. Build and push the image to Azure Container Registry (`az acr build -t ohs-app:latest -f Containerfile .`).
2. Run it in Azure Container Apps (ingress port 8080, health probe `/api/health`).
3. Use Azure Database for PostgreSQL Flexible Server. Set `DATABASE_URL` with `?sslmode=require`.
4. Put `SESSION_SECRET` in a secret, set `COOKIE_SECURE=true`, do not set `SEED_DEMO`.

The app runs the database migrations at start.

## Status and limits

This is a working prototype (version 0.5). It is ready for a demo and a guided test with
fictional data. Before real employee data, these points are open:

- Production bootstrap without demo users, user lifecycle (deactivate, password reset), MFA.
- Bulk import of employees and exposures.
- Backup and restore procedure.
- The retention period needs a decision by the data protection officer
  (see `docs/COMPLIANCE.md`). The current value is a product default.
- Betriebsvereinbarung, DPIA and processor contract.

## License

MIT, see `LICENSE`.
