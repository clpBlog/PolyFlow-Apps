#!/bin/bash
# Requires a Mac with the iOS SDK (Xcode) and XcodeGen. No team or provisioning
# identifiers are stored here. Open the generated project to sign for a device.
set -euo pipefail
cd "$(dirname "$0")"
xcodebuild -version
command -v xcodegen >/dev/null || { echo 'Install XcodeGen before building.' >&2; exit 1; }
python3 ../build_assets.py "$@"
xcodegen generate
xcodebuild -project PolyFlow.xcodeproj -scheme PolyFlow -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath ../../.runtime/ios \
  CODE_SIGNING_ALLOWED=NO build
