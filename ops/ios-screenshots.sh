#!/bin/bash
# Makes the App Store screenshots of HomeClimate in the iOS Simulator, from the mock service's
# "healthy" sample data: no HomeKit, no signing and no Apple account needed.
#
#   ops/ios-screenshots.sh [folder]      default: ops/out/screenshots
#
# Four screens (Now, Rooms, Schedule, Settings) for each display App Store Connect asks for: the
# 6.9-inch iPhone, the 6.3-inch iPhone and the 13-inch iPad. For each one it makes a fresh
# simulator, sets the status bar to 9:41 with full battery and Wi-Fi, runs the AppStoreScreenshots
# UI test, checks the images' sizes, then deletes the simulator.
#
# Needs a Mac with Xcode 26 or later and XcodeGen (brew install xcodegen). CI runs it on every change
# to the app (.github/workflows/ios-screenshots.yml) and keeps the images on the run's page.
set -euo pipefail

usage() { echo "usage: ops/ios-screenshots.sh [folder]    (default: ops/out/screenshots)"; }
die() {
  echo "ios-screenshots: $*" >&2
  exit 1
}
step() { printf '\n== %s\n' "$*"; }

case "${1:-}" in
  -h | --help)
    usage
    exit 0
    ;;
  -*)
    echo "Unknown option: $1" >&2
    usage >&2
    exit 2
    ;;
esac

# Display | sizes App Store Connect accepts, portrait | simulators to try, best first
SLOTS=(
  "iphone-6.9|1320x2868 1290x2796 1260x2736|iPhone 17 Pro Max,iPhone 16 Pro Max,iPhone 16 Plus,iPhone 15 Pro Max"
  "iphone-6.3|1206x2622 1179x2556|iPhone 17 Pro,iPhone 17,iPhone 16 Pro,iPhone 16,iPhone 15 Pro,iPhone 15"
  "ipad-13|2064x2752 2048x2732|iPad Pro 13-inch (M5),iPad Pro 13-inch (M4),iPad Air 13-inch (M3),iPad Air 13-inch (M2)"
)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT/ios/HomeClimate"

[ "$(uname -s)" = Darwin ] || die "this needs a Mac with Xcode."
XCODE_VERSION="$(xcodebuild -version 2>/dev/null | awk 'NR == 1 { print $2 }')" || true
[ -n "$XCODE_VERSION" ] ||
  die "Xcode isn't set up: install it from the App Store, open it once, then run: sudo xcode-select -s /Applications/Xcode.app"
[ "${XCODE_VERSION%%.*}" -ge 26 ] 2>/dev/null ||
  die "Xcode $XCODE_VERSION is too old: use Xcode 26 or later, as for uploads."
command -v xcodegen >/dev/null 2>&1 || die "XcodeGen not found: brew install xcodegen"
command -v python3 >/dev/null 2>&1 || die "python3 not found: it comes with Xcode's command line tools."

OUT="${1:-$ROOT/ops/out/screenshots}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)" # the UI test runs in the simulator and needs the full path
WORK="$(mktemp -d "${TMPDIR:-/tmp}/homeclimate-screenshots.XXXXXX")"

# Simulators made by this run, removed again on the way out.
CREATED=""
cleanup() {
  for udid in $CREATED; do
    xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
    xcrun simctl delete "$udid" >/dev/null 2>&1 || true
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

# Prints "<device type>|<runtime>|<name>" for the first of the wanted simulators (comma-separated)
# that an installed iOS runtime supports, trying the newest runtime first. Prints nothing if none.
pick_simulator() {
  xcrun simctl list -j | python3 -I -c '
import json
import sys

wanted = [name.strip() for name in sys.argv[1].split(",")]
data = json.load(sys.stdin)

def version(runtime):
    return [int(part) if part.isdigit() else 0 for part in str(runtime.get("version", "0")).split(".")]

runtimes = [r for r in data.get("runtimes", [])
            if r.get("isAvailable") and str(r.get("platform", r.get("name", ""))).startswith("iOS")]
for runtime in sorted(runtimes, key=version, reverse=True):
    types = runtime.get("supportedDeviceTypes") or data.get("devicetypes", [])
    by_name = {t.get("name"): t.get("identifier") for t in types}
    for name in wanted:
        if by_name.get(name):
            print(by_name[name] + "|" + runtime["identifier"] + "|" + name)
            sys.exit(0)
' "$1"
}

# Checks one display's images: four PNGs, each a size App Store Connect accepts for that display.
# Prints the ones with an alpha channel (App Store Connect refuses those), one per line.
check_images() { # folder, display, accepted sizes
  python3 -I - "$1" "$2" "$3" <<'PY'
import struct
import sys
from pathlib import Path

folder, display, sizes = Path(sys.argv[1]), sys.argv[2], sys.argv[3].split()
files = sorted(folder.glob(display + "-*.png"))
if len(files) != 4:
    sys.exit(f"expected 4 {display} screenshots in {folder}, found {len(files)}")
for path in files:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        sys.exit(f"{path.name} isn't a PNG")
    width, height = struct.unpack(">II", data[16:24])
    if f"{width}x{height}" not in sizes:
        sys.exit(f"{path.name} is {width} x {height}, but App Store Connect takes {', '.join(sizes)} for this display")
    alpha = data[25] in (4, 6)  # grey + alpha, RGBA
    pos = 8
    while pos + 8 <= len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        if kind == b"tRNS":
            alpha = True
        if kind == b"IEND":
            break
        pos += 12 + length
    if alpha:
        print(path)
PY
}

step "Generating the Xcode project"
cd "$APP_DIR"
xcodegen generate
PROJECT="$APP_DIR/HomeClimate.xcodeproj"

step "Building the app and its UI tests for the Simulator"
xcodebuild build-for-testing -project "$PROJECT" -scheme HomeClimate \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$WORK/DerivedData" \
  CODE_SIGNING_ALLOWED=NO -quiet
XCTESTRUN="$(find "$WORK/DerivedData/Build/Products" -maxdepth 1 -name '*.xctestrun' | head -1)"
[ -n "$XCTESTRUN" ] || die "the build left no .xctestrun file to run the UI test from."

rm -f "$OUT"/iphone-6.9-* "$OUT"/iphone-6.3-* "$OUT"/ipad-13-*

for entry in "${SLOTS[@]}"; do
  IFS='|' read -r SLOT SIZES NAMES <<<"$entry"
  PICK="$(pick_simulator "$NAMES")"
  [ -n "$PICK" ] ||
    die "no simulator for $SLOT: none of ${NAMES//,/, } is available. Add the newest iOS simulator in Xcode > Settings > Components, or run: xcodebuild -downloadPlatform iOS"
  TYPE="${PICK%%|*}"
  REST="${PICK#*|}"
  RUNTIME="${REST%%|*}"
  NAME="${REST#*|}"

  step "$SLOT: a new $NAME simulator"
  UDID="$(xcrun simctl create "HomeClimate screenshots $SLOT" "$TYPE" "$RUNTIME")"
  CREATED="$CREATED $UDID"
  xcrun simctl boot "$UDID"
  xcrun simctl bootstatus "$UDID" >/dev/null
  xcrun simctl ui "$UDID" appearance light
  xcrun simctl status_bar "$UDID" override --time 9:41 --dataNetwork wifi --wifiMode active \
    --wifiBars 3 --cellularMode notSupported --batteryState charged --batteryLevel 100

  # xcodebuild passes TEST_RUNNER_* variables to the UI test without the prefix.
  TEST_RUNNER_SCREENSHOT_DIR="$OUT" TEST_RUNNER_SCREENSHOT_PREFIX="$SLOT" \
    xcodebuild test-without-building -xctestrun "$XCTESTRUN" \
    -destination "platform=iOS Simulator,id=$UDID" \
    -only-testing:HomeClimateUITests/AppStoreScreenshots/testTakeScreenshots -quiet

  ALPHA="$(check_images "$OUT" "$SLOT" "$SIZES")" ||
    die "the $SLOT screenshots didn't pass the check above."
  if [ -n "$ALPHA" ]; then
    while IFS= read -r png; do
      sips -s format jpeg -s formatOptions best "$png" --out "${png%.png}.jpg" >/dev/null
      rm -f "$png"
      echo "Saved $(basename "${png%.png}").jpg as a JPEG instead: the PNG had an alpha channel."
    done <<<"$ALPHA"
  fi
  xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
done

step "Done"
cat <<EOF
The screenshots are in $OUT, in the order to upload them (1 Now, 2 Rooms, 3 Schedule, 4 Settings):
  iphone-6.9-*   the largest iPhone size (6.9-inch)
  iphone-6.3-*   the medium iPhone size (6.3-inch)
  ipad-13-*      the 13-inch iPad size
EOF
