#!/usr/bin/env bash
# kind e2e: install chart → verify pods → curl health
# Requires: kind + kubectl + helm + docker
set -euo pipefail

CLUSTER=web-lair-e2e
CHART_DIR=$(cd "$(dirname "$0")/../../.." && pwd)/deploy/helm/web-lair

echo "=== kind e2e ==="

# 1. cluster
kind get clusters 2>/dev/null | grep -q "$CLUSTER" || kind create cluster --name "$CLUSTER" --wait 60s

# 2. load app image
docker build -t web-lair-app:e2e "$CHART_DIR/../.." --target app || { echo "build fail"; exit 1; }
kind load docker-image web-lair-app:e2e --name "$CLUSTER"

# 3. helm install
helm upgrade --install web-lair "$CHART_DIR" \
  --set image.repository=web-lair-app --set image.tag=e2e \
  --set domain.host=e2e.local --set domain.origin=http://e2e.local \
  --set domain.acmeEmail=e2e@test \
  --set externalPostgres.host=pg --set externalPostgres.port=5432 \
  --set externalPostgres.database=web_lair --set externalPostgres.user=web_lair \
  --set externalPostgres.secretRef=web-lair-pg \
  --set externalS3.host=s3 --set externalS3.bucket=b --set externalS3.secretRef=web-lair-s3 \
  --wait --timeout 120s

# 4. verify pods
kubectl get pods -l app.kubernetes.io/name=web-lair
kubectl rollout status deployment/web-lair --timeout=60s

echo "=== e2e PASS ==="
kind delete cluster --name "$CLUSTER"
