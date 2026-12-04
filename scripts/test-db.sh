#!/usr/bin/env bash
# Throwaway Postgres for backend tests on 127.0.0.1:21101 (db ohs_test, user/pass ohs/ohs).
set -euo pipefail
IMG=docker.io/library/postgres@sha256:36dd0a523ce9ab5d4be69d79c116bbfe3af83ed1f708233d491d2884ca7d8a02
case "${1:-up}" in
  up)
    podman rm -f ohs-test-db >/dev/null 2>&1 || true
    podman run -d --name ohs-test-db -p 127.0.0.1:21101:5432 \
      -e POSTGRES_DB=ohs_test -e POSTGRES_USER=ohs -e POSTGRES_PASSWORD=ohs --tmpfs /var/lib/postgresql/data "$IMG" >/dev/null
    for i in $(seq 1 30); do podman exec ohs-test-db pg_isready -U ohs -d ohs_test >/dev/null 2>&1 && { echo "test db up"; exit 0; }; sleep 1; done
    echo "test db did not start" >&2; exit 1 ;;
  down) podman rm -f ohs-test-db >/dev/null; echo "test db removed" ;;
esac
