#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/native/bin/yaren-eventkit"
mkdir -p "$ROOT/native/bin"

swiftc -O \
  -target arm64-apple-macosx14.0 \
  "$ROOT/native/eventkit/main.swift" \
  -o "$OUT" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$ROOT/native/eventkit/Info.plist"

codesign -s - --identifier app.yaren.eventkit "$OUT"
