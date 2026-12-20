#!/bin/bash
# Makes the App Store screenshots of HomeClimate in the iOS Simulator, from the mock service's
# "healthy" sample data: no HomeKit, no signing and no Apple account needed.
#
#   ops/ios-screenshots.sh [--only <display> [--simulator <UDID>]] [folder]
#                                                       default folder: ops/out/screenshots
#
# Four screens (Now, Rooms, Schedule, Settings) for each display: the 6.9-inch iPhone, the 6.3-inch
# iPhone, the 13-inch iPad and the iPhone Duo's outer display, which is the one its simulator shows
# when it starts. The iPhone Duo is skipped if Xcode has no simulator for it. For each display it
# makes a fresh simulator, sets the status bar to 9:41 with full battery and Wi-Fi, runs the
# AppStoreScreenshots UI test, checks the images' sizes, then deletes the simulator. It also
# captions the first three screens the way the App Store shows them (ops/caption-screenshot.swift)
# and puts those in app-store/ in the same folder. With --only it makes one display's set, such as
# --only iphone-duo-outer, and leaves the other displays' images alone.
#
# Nothing can unfold the iPhone Duo simulator from a script yet, so for its inner display, start an
# iPhone Duo simulator, unfold it in Device Hub and run
#   ops/ios-screenshots.sh --only iphone-duo-inner --simulator <its UDID>
# xcrun simctl list devices booted shows the UDID. --simulator uses that simulator as it is, for
# the one display --only names, and leaves it running.
#
# Needs a Mac with Xcode 26 or later and XcodeGen (brew install xcodegen). CI runs it on every change
# to the app (.github/workflows/ios-screenshots.yml) and keeps the images on the run's page.
set -euo pipefail

# Display | sizes App Store Connect accepts, portrait | simulators to try, best first | caption
# layout | when it's made: always; "optional", only if one of its simulators is available; or
# "unfolded", only on a simulator given with --simulator. No display's name starts with another's.
SLOTS=(
  "iphone-6.9|1320x2868 1290x2796 1260x2736|iPhone 17 Pro Max,iPhone 16 Pro Max,iPhone 16 Plus,iPhone 15 Pro Max|iphone|always"
  "iphone-6.3|1206x2622 1179x2556|iPhone 17 Pro,iPhone 17,iPhone 16 Pro,iPhone 16,iPhone 15 Pro,iPhone 15|iphone|always"
  "ipad-13|2064x2752 2048x2732|iPad Pro 13-inch (M5),iPad Pro 13-inch (M4),iPad Air 13-inch (M3),iPad Air 13-inch (M2)|ipad|always"
  "iphone-duo-outer|1398x2034|iPhone Duo|iphone|optional"
  "iphone-duo-inner|2007x2853|iPhone Duo|iphone|unfolded"
)

# The App Store's captions for screens 1 to 3: screen | headline on an iPhone | headline on an
# iPad | line of text. "\n" breaks the line there.
CAPTIONS=(
  "1-now|Ducted air con,\nmade simple|Ducted air con, made simple|Temperature, heating or cooling, zones\nand quick settings on one screen"
  "2-rooms|Heat the room\nthat matters|Heat the room that matters|Room temperatures from your HomePods.\nTap one to aim the heating at it."
  "3-schedule|Going away?\nPause the schedule|Going away? Pause the schedule|Turn all the heating times off in one tap,\nand back on with another."
)

usage() {
  echo "usage: ops/ios-screenshots.sh [--only <display> [--simulator <UDID>]] [folder]"
  echo "folder: ops/out/screenshots unless given; displays: ${SLOTS[*]%%|*}"
}
die() {
  echo "ios-screenshots: $*" >&2
  exit 1
}
step() { printf '\n== %s\n' "$*"; }

ONLY=""
SIMULATOR=""
FOLDER=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help)
      usage
      exit 0
      ;;
    --only | --simulator)
      if [ $# -lt 2 ]; then
        echo "$1 needs a value" >&2
        usage >&2
        exit 2
      fi
      if [ "$1" = --only ]; then ONLY="$2"; else SIMULATOR="$2"; fi
      shift 2
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ -n "$FOLDER" ]; then
        echo "One folder only, not both $FOLDER and $1" >&2
        exit 2
      fi
      FOLDER="$1"
      shift
      ;;
  esac
done

if [ -n "$ONLY" ]; then
  KEEP=()
  for entry in "${SLOTS[@]}"; do
    if [ "${entry%%|*}" = "$ONLY" ]; then KEEP+=("$entry"); fi
  done
  if [ ${#KEEP[@]} -ne 1 ]; then
    echo "Unknown display: $ONLY" >&2
    usage >&2
    exit 2
  fi
  SLOTS=("${KEEP[@]}")
fi
if [ -n "$SIMULATOR" ] && [ -z "$ONLY" ]; then
  echo "--simulator needs --only, to say which display the simulator shows" >&2
  exit 2
fi
if [ -n "$ONLY" ] && [ -z "$SIMULATOR" ] && [ "${SLOTS[0]##*|}" = unfolded ]; then
  echo "$ONLY needs --simulator with the UDID of an iPhone Duo simulator you have unfolded" >&2
  exit 2
fi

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

OUT="${FOLDER:-$ROOT/ops/out/screenshots}"
mkdir -p "$OUT/app-store"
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

# Checks one display's images: that many PNGs, each a size App Store Connect accepts for that
# display. Prints the ones with an alpha channel (App Store Connect refuses those), one per line.
check_images() { # folder, display, accepted sizes, how many
  python3 -I - "$1" "$2" "$3" "$4" <<'PY'
import struct
import sys
from pathlib import Path

folder, display, sizes, count = Path(sys.argv[1]), sys.argv[2], sys.argv[3].split(), int(sys.argv[4])
files = sorted(folder.glob(display + "-*.png"))
if len(files) != count:
    sys.exit(f"expected {count} {display} screenshots in {folder}, found {len(files)}")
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

step "Building the caption tool"
CAPTION="$WORK/caption-screenshot"
xcrun swiftc -O "$ROOT/ops/caption-screenshot.swift" -o "$CAPTION"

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

MADE=""
SKIPPED=""
for entry in "${SLOTS[@]}"; do
  IFS='|' read -r SLOT SIZES NAMES LAYOUT WHEN <<<"$entry"
  rm -f "$OUT/$SLOT"-* "$OUT/app-store/$SLOT"-*
  if [ -n "$SIMULATOR" ]; then
    UDID="$SIMULATOR"
    case "$(xcrun simctl list devices booted)" in
      *"$UDID"*) ;;
      *) die "no running simulator has the UDID $UDID: start it, then try again. xcrun simctl list devices booted lists the running ones." ;;
    esac
    step "$SLOT: simulator $UDID, as it is"
  else
    if [ "$WHEN" = unfolded ]; then
      echo "Skipping $SLOT: it needs an iPhone Duo simulator you have unfolded, given with --simulator."
      SKIPPED="$SKIPPED $SLOT"
      continue
    fi
    PICK="$(pick_simulator "$NAMES")"
    if [ -z "$PICK" ] && [ "$WHEN" = optional ]; then
      echo "Skipping $SLOT: this Xcode has no ${NAMES//,/ or } simulator."
      SKIPPED="$SKIPPED $SLOT"
      continue
    fi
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
  fi
  xcrun simctl ui "$UDID" appearance light
  xcrun simctl status_bar "$UDID" override --time 9:41 --dataNetwork wifi --wifiMode active \
    --wifiBars 3 --cellularMode notSupported --batteryState charged --batteryLevel 100

  # xcodebuild passes TEST_RUNNER_* variables to the UI test without the prefix.
  TEST_RUNNER_SCREENSHOT_DIR="$OUT" TEST_RUNNER_SCREENSHOT_PREFIX="$SLOT" \
    xcodebuild test-without-building -xctestrun "$XCTESTRUN" \
    -destination "platform=iOS Simulator,id=$UDID" \
    -only-testing:HomeClimateUITests/AppStoreScreenshots/testTakeScreenshots -quiet
  if [ -n "$SIMULATOR" ]; then
    xcrun simctl status_bar "$UDID" clear >/dev/null 2>&1 || true
  else
    xcrun simctl shutdown "$UDID" >/dev/null 2>&1 || true
  fi

  HINT=""
  if [ "$WHEN" = unfolded ]; then HINT=" Is the simulator unfolded?"; fi
  ALPHA="$(check_images "$OUT" "$SLOT" "$SIZES" 4)" ||
    die "the $SLOT screenshots didn't pass the check above.$HINT"

  step "$SLOT: captions"
  for caption in "${CAPTIONS[@]}"; do
    IFS='|' read -r SCREEN IPHONE_HEADLINE IPAD_HEADLINE TEXT <<<"$caption"
    HEADLINE="$IPHONE_HEADLINE"
    if [ "$LAYOUT" = ipad ]; then HEADLINE="$IPAD_HEADLINE"; fi
    "$CAPTION" "$OUT/$SLOT-$SCREEN.png" "$OUT/app-store/$SLOT-$SCREEN.png" "$LAYOUT" "$HEADLINE" \
      "$TEXT" || die "couldn't caption $SLOT-$SCREEN.png."
  done
  CAPTIONED_ALPHA="$(check_images "$OUT/app-store" "$SLOT" "$SIZES" 3)" ||
    die "the captioned $SLOT screenshots didn't pass the check above."
  [ -z "$CAPTIONED_ALPHA" ] || die "the captioned $SLOT screenshots have an alpha channel."

  # The captions are made from the PNGs, so any with an alpha channel only become JPEGs now.
  if [ -n "$ALPHA" ]; then
    while IFS= read -r png; do
      sips -s format jpeg -s formatOptions best "$png" --out "${png%.png}.jpg" >/dev/null
      rm -f "$png"
      echo "Saved $(basename "${png%.png}").jpg as a JPEG instead: the PNG had an alpha channel."
    done <<<"$ALPHA"
  fi
  MADE="$MADE $SLOT"
done

describe() {
  case "$1" in
    iphone-6.9) echo "the 6.9-inch iPhone" ;;
    iphone-6.3) echo "the 6.3-inch iPhone (required)" ;;
    ipad-13) echo "the 13-inch iPad (required)" ;;
    iphone-duo-outer) echo "the iPhone Duo's outer display (from April 2027)" ;;
    iphone-duo-inner) echo "the iPhone Duo's inner display (from April 2027)" ;;
  esac
}

step "Done"
echo "The screenshots are in $OUT, four for each display (1 Now, 2 Rooms, 3 Schedule, 4 Settings)."
echo "The ones to upload are in app-store/ in there: screens 1 to 3 with captions, in that order."
for slot in $MADE; do
  printf '  %-20s %s\n' "$slot-*" "$(describe "$slot")"
done
for slot in $SKIPPED; do
  printf '  %-20s %s\n' "$slot-*" "skipped, as said above"
done
