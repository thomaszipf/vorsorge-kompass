#!/usr/bin/env bash
# Build the app image as localhost/ohs-app:latest and print the tag.
set -euo pipefail
cd "$(dirname "$0")/.."
podman build -q -f Containerfile -t localhost/ohs-app:latest . >/dev/null
echo "localhost/ohs-app:latest"
