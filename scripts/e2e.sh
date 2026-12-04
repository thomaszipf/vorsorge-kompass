#!/usr/bin/env bash
# Run the E2E suite in containers against a throwaway stack (own network, own DB,
# fixed APP_NOW, demo seed). A running local instance stays untouched.
# Results: e2e/results/ (results.json, html report, junit.xml).
set -euo pipefail
cd "$(dirname "$0")/.."
NET=ohs-e2e
APP_NOW=${APP_NOW:-2026-12-02}
PG=docker.io/library/postgres@sha256:36dd0a523ce9ab5d4be69d79c116bbfe3af83ed1f708233d491d2884ca7d8a02
PW=mcr.microsoft.com/playwright@sha256:3f936b2fe433744e8e63bb238a2659b9eb1fdd201d7aa65e4c43f2a84726f97c
IMAGE=$(scripts/build.sh)
cleanup() { podman rm -f ohs-e2e-app ohs-e2e-db >/dev/null 2>&1 || true; podman network rm -f $NET >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
podman network create $NET >/dev/null
podman run -d --name ohs-e2e-db --network $NET --network-alias ohs-e2e-db \
  -e POSTGRES_DB=ohs -e POSTGRES_USER=ohs -e POSTGRES_PASSWORD=e2e --tmpfs /var/lib/postgresql/data "$PG" >/dev/null
for i in $(seq 1 30); do podman exec ohs-e2e-db pg_isready -U ohs -d ohs >/dev/null 2>&1 && break; sleep 1; done
podman run -d --name ohs-e2e-app --network $NET --network-alias ohs-e2e-app \
  -e DATABASE_URL=postgres://ohs:e2e@ohs-e2e-db:5432/ohs -e SESSION_SECRET=e2e-secret \
  -e SEED_DEMO=true -e APP_NOW="$APP_NOW" -e TZ=Europe/Berlin "$IMAGE" >/dev/null
for i in $(seq 1 60); do podman exec ohs-e2e-app node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break; sleep 1; done
mkdir -p e2e/results
set +e
podman run --rm --name ohs-e2e-runner --network $NET --ipc=host \
  -v "$PWD/e2e:/e2e:Z" -w /e2e \
  -e BASE_URL=http://ohs-e2e-app:8080 -e DATABASE_URL=postgres://ohs:e2e@ohs-e2e-db:5432/ohs \
  -e APP_NOW="$APP_NOW" -e CI=1 \
  "$PW" bash -lc 'npm ci --no-audit --no-fund >/dev/null && npx playwright test'
RC=$?
set -e
podman logs ohs-e2e-app > e2e/results/app.log 2>&1 || true
echo "e2e exit code: $RC (image $IMAGE)"
exit $RC
