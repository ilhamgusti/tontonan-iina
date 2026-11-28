#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
OUT="dist/tontonan.iinaplgz"
rm -f "$OUT"
zip -r "$OUT" Info.json src ui scripts/hls_proxy.py -x '*.DS_Store'
echo "Packaged: $OUT"
