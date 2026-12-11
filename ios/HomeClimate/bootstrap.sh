#!/bin/sh
# One command for the first build on a Mac: installs XcodeGen if needed, generates the project and opens it.
# Simulator builds need no signing setup. Device builds: see the README, "Signing".
set -e
cd "$(dirname "$0")"
if ! command -v xcodegen >/dev/null 2>&1; then
  if ! command -v brew >/dev/null 2>&1; then
    echo "Install Homebrew (https://brew.sh) or XcodeGen (https://github.com/yonaskolb/XcodeGen), then run this again." >&2
    exit 1
  fi
  brew install xcodegen
fi
xcodegen generate
open HomeClimate.xcodeproj
echo "Pick an iPhone simulator in Xcode and press Run (⌘R). Tests: ⌘U."
