#!/bin/bash
# Builds the HomeClimate app from this checkout and uploads it to App Store Connect for TestFlight.
#
#   ops/ios-release.sh                   tests, archive, checks, upload
#   ops/ios-release.sh --no-upload       the same, but keeps the signed .ipa in ios/HomeClimate/build/
#   ops/ios-release.sh --skip-tests      skips the simulator tests (CI runs them on every change)
#   ops/ios-release.sh --internal-only   uploads as "TestFlight Internal Only"
#   ops/ios-release.sh --allow-dirty     builds even with uncommitted changes (for a test build)
#
# Run it on your own Mac (docs/RELEASING.md, "The family app"). It needs:
#   - Xcode 26 or later, signed in to your Apple Developer team (Xcode > Settings > Apple Accounts).
#     App Store Connect refuses uploads built with an older Xcode.
#   - ios/HomeClimate/Config/Signing.local.xcconfig with your team ID and bundle ID prefix.
#   - XcodeGen (brew install xcodegen), and the app's record in App Store Connect.
#
# Each run gets a new build number from the date and time, such as 20261214.1030. A TestFlight
# build can be tested for 90 days, so run this again at least every two months.
# Coding agents run it with --no-upload only (AGENTS.md).
set -euo pipefail

usage() { sed -n '4,8p' "$0" | sed 's/^# \{0,1\}//'; }

UPLOAD=1
TESTS=1
INTERNAL=false
ALLOW_DIRTY=0
for arg in "$@"; do
  case "$arg" in
    --no-upload) UPLOAD=0 ;;
    --skip-tests) TESTS=0 ;;
    --internal-only) INTERNAL=true ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

die() {
  echo "ios-release: $*" >&2
  exit 1
}
step() { printf '\n== %s\n' "$*"; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT/ios/HomeClimate"
LOCAL="$APP_DIR/Config/Signing.local.xcconfig"

# --- Before building anything ------------------------------------------------------------------

[ "$(uname -s)" = Darwin ] || die "this needs a Mac with Xcode."
XCODE_VERSION="$(xcodebuild -version 2>/dev/null | awk 'NR == 1 { print $2 }')" || true
[ -n "$XCODE_VERSION" ] ||
  die "Xcode isn't set up: install it from the App Store, open it once, then run: sudo xcode-select -s /Applications/Xcode.app"
[ "${XCODE_VERSION%%.*}" -ge 26 ] 2>/dev/null ||
  die "Xcode $XCODE_VERSION is too old: App Store Connect only accepts uploads built with Xcode 26 or later."
command -v xcodegen >/dev/null 2>&1 ||
  die "XcodeGen not found: brew install xcodegen (or run ios/HomeClimate/bootstrap.sh once)."

[ -f "$LOCAL" ] ||
  die "no $LOCAL. Copy Config/Signing.local.xcconfig.example to it and fill in your team ID and bundle ID prefix (ios/HomeClimate/README.md, \"Signing\")."
setting() { sed -n -E "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*([^[:space:]/]*).*/\1/p" "$LOCAL" | tail -1; }
TEAM="$(setting DEVELOPMENT_TEAM)"
PREFIX="$(setting BUNDLE_ID_PREFIX)"
if ! [[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]] || [ "$TEAM" = ABCDE12345 ]; then
  die "DEVELOPMENT_TEAM in $LOCAL isn't your team ID: 10 letters and digits, shown at developer.apple.com > Account > Membership details."
fi
case "$PREFIX" in
  "" | au.yourname.home | au.example.home) die "set BUNDLE_ID_PREFIX in $LOCAL to a reverse-DNS prefix you own." ;;
esac
BUNDLE_ID="$PREFIX.homeclimate"

cd "$ROOT"
if [ -n "$(git status --porcelain --untracked-files=no)" ] && [ "$ALLOW_DIRTY" = 0 ]; then
  die "the working tree has uncommitted changes. Commit them first, or pass --allow-dirty for a test build."
fi
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
COMMIT="$(git rev-parse --short HEAD)"
[ "$BRANCH" = main ] || echo "Note: building from the branch $BRANCH, not main."

VERSION="$(sed -n -E 's/^[[:space:]]*MARKETING_VERSION:[[:space:]]*"?([0-9.]+)"?.*/\1/p' "$APP_DIR/project.yml" | head -1)"
[ -n "$VERSION" ] || die "couldn't read MARKETING_VERSION from ios/HomeClimate/project.yml."
STAMP="$(date +%Y%m%d%H%M)"
BUILD="${STAMP:0:8}.$((10#${STAMP:8:4}))" # e.g. 20261214.930 for 09:30; always increases
BUILD_DIR="$APP_DIR/build"
ARCHIVE="$BUILD_DIR/HomeClimate-$VERSION-$BUILD.xcarchive"
EXPORT_DIR="$BUILD_DIR/export-$BUILD"
OPTIONS="$BUILD_DIR/ExportOptions-$BUILD.plist"
ENTITLEMENTS="$BUILD_DIR/entitlements-$BUILD.plist"
mkdir -p "$BUILD_DIR"

echo "HomeClimate $VERSION ($BUILD) from $COMMIT, bundle ID $BUNDLE_ID, team $TEAM, Xcode $XCODE_VERSION"
trap 'echo "ios-release: stopped at the step above. If its error mentions an account, certificate or profile, check that Xcode > Settings > Apple Accounts shows you signed in to the team, then run this again. docs/RELEASING.md lists other fixes." >&2' ERR

# --- Build -------------------------------------------------------------------------------------

# Plain commands, not ( … ) subshells: the bash 3.2 that macOS ships skips the ERR trap when a
# subshell fails.
step "Generating the Xcode project"
cd "$APP_DIR"
xcodegen generate
cd "$ROOT"
PROJECT="$APP_DIR/HomeClimate.xcodeproj"

if [ "$TESTS" = 1 ]; then
  step "Unit and UI tests on the iOS Simulator"
  # A plain numbered iPhone first, such as "iPhone 17", as CI uses; then any iPhone.
  SIMS="$(xcrun simctl list devices available)"
  SIM="$(grep -E '^[[:space:]]+iPhone [0-9]+ \(' <<<"$SIMS" | head -1 || true)"
  [ -n "$SIM" ] || SIM="$(grep -E '^[[:space:]]+iPhone' <<<"$SIMS" | head -1 || true)"
  UDID="$(grep -oE '[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}' <<<"$SIM" || true)"
  [ -n "$UDID" ] || die "no iPhone simulator found. Add one with: xcodebuild -downloadPlatform iOS (or pass --skip-tests)."
  echo "On the $(sed -E 's/^[[:space:]]+//; s/ \(.*//' <<<"$SIM") simulator"
  xcodebuild test -project "$PROJECT" -scheme HomeClimate \
    -destination "platform=iOS Simulator,id=$UDID" CODE_SIGNING_ALLOWED=NO -quiet
fi

step "Archiving"
rm -rf "$ARCHIVE" "$EXPORT_DIR" # left by a run in the same minute
xcodebuild archive -project "$PROJECT" -scheme HomeClimate \
  -configuration Release -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates CURRENT_PROJECT_VERSION="$BUILD" -quiet
APP="$ARCHIVE/Products/Applications/HomeClimate.app"
[ -d "$APP" ] || die "the archive has no app at $APP."

step "Checking the app before it leaves this Mac"
CHECK_ARGS=(--min-sdk 26 --icon "$APP_DIR/Sources/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
if codesign -d --entitlements - --xml "$APP" >"$ENTITLEMENTS" 2>/dev/null && [ -s "$ENTITLEMENTS" ]; then
  CHECK_ARGS+=(--entitlements "$ENTITLEMENTS")
else
  echo "Note: couldn't read the app's entitlements, so that check is skipped."
fi
python3 -I "$APP_DIR/check-release.py" "$APP" "${CHECK_ARGS[@]}"

# --- Sign for distribution and upload (or export) ----------------------------------------------

DESTINATION="upload"
[ "$UPLOAD" = 1 ] || DESTINATION="export"
cat >"$OPTIONS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DESTINATION</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><$INTERNAL/>
</dict>
</plist>
PLIST
plutil -lint "$OPTIONS" >/dev/null

if [ "$UPLOAD" = 1 ]; then step "Uploading to App Store Connect"; else step "Signing for distribution (not uploading)"; fi
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OPTIONS" \
  -exportPath "$EXPORT_DIR" -allowProvisioningUpdates -quiet

trap - ERR
if [ "$UPLOAD" = 1 ]; then
  REFRESH="$(date -v+80d '+%d %B %Y' 2>/dev/null || date -d '+80 days' '+%d %B %Y')"
  cat <<EOF

Uploaded HomeClimate $VERSION ($BUILD) from $COMMIT.
App Store Connect takes a few minutes to process it and emails you when it's done. Then it shows
under TestFlight, and a group with automatic distribution (docs/RELEASING.md) gets it straight away.
Testers can use it for 90 days: upload the next build by $REFRESH.
EOF
else
  echo
  echo "Built and signed HomeClimate $VERSION ($BUILD) from $COMMIT: $EXPORT_DIR. Nothing was uploaded."
fi
