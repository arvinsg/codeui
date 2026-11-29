#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="${ARVINUI_NODE_BIN:-}"
if [ -z "$NODE_BIN" ]; then
  if [ -x "$ROOT/.runtime/node" ]; then NODE_BIN="$ROOT/.runtime/node"; else NODE_BIN="$(command -v node || true)"; fi
fi
if [ ! -x "$NODE_BIN" ] || ! "$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  echo '需要 Node.js 22+；可通过 ARVINUI_NODE_BIN 指定绝对路径，或将 .runtime/node 链接到所需 Node 可执行文件。' >&2
  exit 1
fi
exec "$NODE_BIN" "$ROOT/scripts/service.mjs" start "$@"
