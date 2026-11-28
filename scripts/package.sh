#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
OUT="dist/tontonan.iinaplgz"
rm -f "$OUT"
zip -r "$OUT" Info.json src ui -x '*.DS_Store'
echo "Packaged: $OUT"
