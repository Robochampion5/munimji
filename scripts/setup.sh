#!/usr/bin/env bash
# One-shot setup from a clean clone: fetch Omega (vendor/ is gitignored), build the three packages ShopPilot links, install the app.
# Needs: git, node >= 22, pnpm 10.12.1 (corepack enable && corepack prepare pnpm@10.12.1 --activate). No API keys.
set -euo pipefail
OMEGA_REPO="${OMEGA_REPO:-https://github.com/future-agi/omega}"
OMEGA_REF="d8e4dbfb847111f078f018ba21dc39003357c0eb" # the commit ShopPilot was built and tested against
cd "$(dirname "$0")/.."

need() { command -v "$1" >/dev/null || { echo "missing: $1" >&2; exit 1; }; }
need git; need node; need pnpm
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "node 22 or newer is required (found $(node -v))" >&2; exit 1; }
[ "$(pnpm -v)" = "10.12.1" ] || echo "warning: pnpm $(pnpm -v) found; 10.12.1 is the tested version" >&2

[ -d vendor/omega/.git ] || git clone "$OMEGA_REPO" vendor/omega
git -C vendor/omega checkout --quiet "$OMEGA_REF"
(cd vendor/omega && pnpm install --frozen-lockfile && pnpm --filter @omega/core... --filter @omega/memory... --filter @omega/gateway... build)
(cd shoppilot-app && pnpm install --frozen-lockfile)
echo "setup done. Next: cd shoppilot-app && pnpm test && pnpm demo && pnpm evals"
