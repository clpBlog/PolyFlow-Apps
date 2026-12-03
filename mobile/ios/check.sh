#!/bin/bash
# Swift syntax plus platform-independent policy tests on macOS without Xcode.
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
swiftc -parse Sources/*.swift
node Tests/file-script.mjs
node Tests/login-script.mjs
swiftc -module-cache-path "${SWIFT_MODULECACHE_PATH:-$tmp/cache}" -swift-version 5 \
  Sources/{Policy,Pairing,OneHop,Materials,DeepSeek,CanvasHop}.swift Tests/*.swift -o "$tmp/check"
"$tmp/check"
