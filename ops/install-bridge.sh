#!/usr/bin/env bash
# Install, update or reconfigure the bridge as a background service on the always-on Mac. launchd
# then starts it after every restart and again if it stops, so it no longer depends on a Terminal
# window. Run it from Terminal on that Mac, from the repo folder.
#
#   ops/install-bridge.sh --module-host 192.168.1.142 --rooms kitchen    first time: goes live
#   ops/install-bridge.sh                                                  after git pull + pnpm install
#   ops/install-bridge.sh --comfort on                                     change a setting
#
#   --module-host <ip>   the module's reserved IP address
#   --rooms <list>       HomePod rooms: "kitchen", or "kitchen,bed1=Main bedroom"
#   --zones <list>       which zone each HomePod is in: "kitchen=downstairs,upstairs=upstairs".
#                        While a zone is on, its HomePod gives the temperature. "none" unlinks them.
#   --comfort on|off     comfort control from the HomePod readings (off after a first install)
#   --humidity on|off    HomePod humidity sensors (off unless your Shortcut sends humidity)
#   --reconnect-every <seconds|never>
#                        planned reconnects to the module (default 1080 s, 18 minutes); "never"
#                        reconnects only when a connection fails
#   --app-reports <owner/name|local|off>
#                        problem reports from the HomeClimate app: also open an issue in that private
#                        GitHub repository (it asks for the token once and keeps it in .env), keep
#                        them on this Mac only (the default), or take none
#   --debug on|off       Homebridge's debug log, with what the bridge and the module say to each
#                        other (except routine polls). Turn it off again when you're done.
#   --daemon             start at boot, before anyone logs in (needs an admin account; the default
#                        when you are an admin). macOS asks for your password.
#   --agent              start when you log in (no admin rights needed; the default otherwise)
#   --storage <dir>      Homebridge storage folder (default ~/.homebridge)
#
# Check it with ops/bridge-status.mjs. Stop and remove it with ops/uninstall-bridge.sh.
set -euo pipefail

LABEL="home.climate.bridge"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(dirname "$HERE")"
PLUGIN="$REPO/packages/homebridge-bonaire-local"
AGENT_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DAEMON_PLIST="/Library/LaunchDaemons/$LABEL.plist"
GUI="gui/$(id -u)"
LOG="$HOME/Library/Logs/climate-bridge.log"
STORAGE="$HOME/.homebridge"
MODE=""
DEBUG=""
REPORTS=""
CONFIG_ARGS=()

die() {
  echo "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --module-host | --rooms | --zones | --comfort | --humidity | --reconnect-every)
      [[ $# -ge 2 ]] || die "$1 needs a value (see --help)"
      CONFIG_ARGS+=("$1" "$2")
      shift 2
      ;;
    --app-reports)
      [[ $# -ge 2 && ("$2" == local || "$2" == off || "$2" == ?*/?*) ]] ||
        die "--app-reports needs a GitHub repository as owner/name, local or off"
      REPORTS="$2"
      CONFIG_ARGS+=("$1" "$2")
      shift 2
      ;;
    --storage)
      [[ $# -ge 2 ]] || die "--storage needs a folder"
      STORAGE="$2"
      shift 2
      ;;
    --debug)
      [[ $# -ge 2 && ("$2" == on || "$2" == off) ]] || die "--debug needs on or off"
      DEBUG="$2"
      shift 2
      ;;
    --daemon) MODE=daemon && shift ;;
    --agent) MODE=agent && shift ;;
    -h | --help)
      sed -n '2,30p' "$0" | sed -E 's/^# ?//'
      exit 0
      ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

# ------------------------------------------------------------------ checks

[[ "$(uname)" == "Darwin" ]] || die "This installs a macOS service; run it on the always-on Mac."
[[ "$(id -u)" != 0 ]] || die "Run this as yourself, without sudo. It asks for your password if it needs it."
case "$REPO/" in
  "$HOME/Documents/"* | "$HOME/Desktop/"* | "$HOME/Downloads/"* | "$HOME/Library/Mobile Documents/"* | "$HOME/Library/CloudStorage/"*)
    die "The repo is in $REPO. macOS doesn't let background services run scripts from Documents,
Desktop, Downloads or cloud folders. Clone it to a plain folder such as ~/bonaire-homekit."
    ;;
esac
mkdir -p "$STORAGE"
STORAGE="$(cd "$STORAGE" && pwd -P)"
# Homebridge keeps the HomeKit pairing keys and setup code here, and .env holds the relay token:
# keep both readable by you only (SECURITY.md).
chmod 700 "$STORAGE"
[[ ! -f "$REPO/.env" ]] || chmod 600 "$REPO/.env"
if [[ "$REPO$HOME$STORAGE" == *[\&\<\>#\"]* ]]; then
  die "The repo, home or storage path contains & < > # or \", which can't go in the launchd file."
fi

NODE="$(command -v node || true)"
[[ "$NODE" == /* ]] || die "node isn't on your PATH. Open a new Terminal window and try again."
NODE_MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" == 22 || "$NODE_MAJOR" == 24 || "$NODE_MAJOR" == 26 ]] ||
  die "This needs Node 22, 24 or 26 (found $("$NODE" --version) at $NODE). With nvm: nvm install 24"
# The plugin's engines field names the first release of each line with the latest security fixes.
# An older one still runs, so say so rather than stop.
NODE_FLOOR="$("$NODE" -e '
  const engines = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).engines.node;
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  for (const part of engines.split("||")) {
    const [M, m, p] = part.trim().replace(/^\^/, "").split(".").map(Number);
    if (M === major && (minor < m || (minor === m && patch < p))) console.log([M, m, p].join("."));
  }' "$PLUGIN/package.json" || true)"
if [[ -n "$NODE_FLOOR" ]]; then
  echo "Note: Node $("$NODE" --version) is older than $NODE_FLOOR, which has the latest security"
  echo "fixes. The bridge still runs. To update with nvm: nvm install $NODE_MAJOR, then"
  echo "npm install -g pnpm@10.28.0 (nvm keeps tools per version), then run this again."
  echo
fi
command -v pnpm >/dev/null 2>&1 || die "pnpm isn't on your PATH (npm install -g pnpm@10.28.0)."
[[ -f "$PLUGIN/node_modules/homebridge/bin/homebridge.js" ]] ||
  die "Homebridge isn't installed in the repo yet. Run: pnpm install"

TOKEN_LINE="$(grep -E '^[[:space:]]*RELAY_TOKEN[[:space:]]*=' "$REPO/.env" 2>/dev/null | tail -n 1 || true)"
TOKEN_VALUE="$(printf '%s' "${TOKEN_LINE#*=}" | sed -E 's/^[[:space:]]*//; s/[[:space:]]*$//; s/^["'\'']//; s/["'\'']$//')"
if [[ ${#TOKEN_VALUE} -lt 16 || "$TOKEN_VALUE" == replace-* ]]; then
  die "Set RELAY_TOKEN in $REPO/.env first: the same token your Climate Relay Shortcut sends."
fi
# The relay API also refuses a token without some variety, so check it here, before anything stops.
if ! RELAY_TOKEN_CHECK="$TOKEN_VALUE" "$NODE" -e \
  'process.exit(new Set(process.env.RELAY_TOKEN_CHECK).size >= 8 ? 0 : 1)'; then
  die "RELAY_TOKEN in $REPO/.env needs at least 8 different characters. Make a random one with
openssl rand -hex 24, and put the same token in your Climate Relay Shortcut."
fi
unset TOKEN_LINE TOKEN_VALUE

# The GitHub token for the app's problem reports goes in .env too, typed here so that it's never on a
# command line. To change it, delete its line from .env and run this again.
if [[ "$REPORTS" == */* ]] &&
  ! grep -qE '^[[:space:]]*GITHUB_REPORTS_TOKEN[[:space:]]*=[[:space:]]*[^[:space:]]' "$REPO/.env"; then
  [[ -t 0 ]] || die "Set GITHUB_REPORTS_TOKEN in $REPO/.env first (ops/README.md, \"Problem reports\")."
  echo "Paste the GitHub token for $REPORTS and press Return. It doesn't show as you paste it."
  GITHUB_TOKEN=""
  read -rs GITHUB_TOKEN || true
  echo
  [[ "$GITHUB_TOKEN" =~ ^[A-Za-z0-9_]{20,255}$ ]] ||
    die "That doesn't look like a GitHub token (ops/README.md, \"Problem reports\"). Nothing was changed."
  printf '\n# Posts problem reports from the app to %s on GitHub\nGITHUB_REPORTS_TOKEN=%s\n' \
    "$REPORTS" "$GITHUB_TOKEN" >>"$REPO/.env"
  unset GITHUB_TOKEN
fi

if pgrep -f "ops/dev-homebridge.mjs" >/dev/null 2>&1; then
  die "The test bridge (pnpm dev:bridge) is running. Stop it first: Ctrl-C in its Terminal window."
fi
if pgrep -f "packages/myclimate/src/cli.ts" >/dev/null 2>&1; then
  die "The myclimate probe is running on this Mac. Stop it first (Ctrl-C): the module takes one client."
fi

if [[ -z "$MODE" ]]; then
  if id -Gn | tr ' ' '\n' | grep -qx admin; then MODE=daemon; else MODE=agent; fi
fi

# ------------------------------------------------------------------ build and configure

echo "Building the plugin (pnpm bundle)…"
BUILD_LOG="$(mktemp "${TMPDIR:-/tmp}/bonaire-bundle.XXXXXX")"
if ! (cd "$REPO" && pnpm bundle) >"$BUILD_LOG" 2>&1; then
  cat "$BUILD_LOG" >&2
  die "The build failed. Run pnpm install, then try again."
fi
rm -f "$BUILD_LOG"

echo
"$NODE" "$HERE/live-config.mjs" --storage "$STORAGE" ${CONFIG_ARGS[@]+"${CONFIG_ARGS[@]}"} ||
  die "Nothing was changed."
echo

config_value() {
  "$NODE" -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const p = (c.platforms || []).find((x) => x && x.platform === "BonaireLocal") || {};
    const values = {
      relayPort: (p.relay || {}).port || 8587,
      hapPort: (c.bridge || {}).port || 51826,
      listenPort: (p.module || {}).listenPort || 10003,
      relayBindAddress: (p.relay || {}).bindAddress || "",
    };
    console.log(values[process.argv[2]]);' "$STORAGE/config.json" "$1"
}
RELAY_PORT="$(config_value relayPort)"
HAP_PORT="$(config_value hapPort)"
LISTEN_PORT="$(config_value listenPort)"
RELAY_BIND="$(config_value relayBindAddress)"

if [[ -n "$RELAY_BIND" && "$RELAY_BIND" != 127.0.0.1 ]]; then
  echo "Note: the relay API listens on $RELAY_BIND. Its token crosses your network in plain HTTP,"
  echo "so only use that address on a network you trust (see SECURITY.md)."
fi

# ------------------------------------------------------------------ stop the old service

if [[ "$MODE" == daemon || -f "$DAEMON_PLIST" ]]; then
  echo "macOS may ask for your password: the bridge runs as a LaunchDaemon so it starts at boot."
  sudo -v
fi
launchctl bootout "$GUI/$LABEL" 2>/dev/null || true
if [[ -f "$DAEMON_PLIST" ]]; then
  sudo launchctl bootout "system/$LABEL" 2>/dev/null || true
fi
if [[ "$MODE" == daemon && -f "$AGENT_PLIST" ]]; then
  rm -f "$AGENT_PLIST"
fi
if [[ "$MODE" == agent && -f "$DAEMON_PLIST" ]]; then
  sudo rm -f "$DAEMON_PLIST"
fi

# lsof exits 1 when nothing is listening, which is the normal case.
port_holder() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR == 2 { print $1 " (pid " $2 ")" }' || true
}
for port in "$LISTEN_PORT" "$RELAY_PORT" "$HAP_PORT"; do
  holder="$(port_holder "$port")"
  for _ in 1 2 3 4 5; do
    [[ -n "$holder" ]] || break
    sleep 2
    holder="$(port_holder "$port")"
  done
  [[ -z "$holder" ]] || die "Port $port is in use by $holder. Stop that first; the bridge needs it."
done

# ------------------------------------------------------------------ install

mkdir -p "$STORAGE/plugins/homebridge-bonaire-local/dist" "$HOME/Library/Logs" "$HOME/Library/LaunchAgents"
cp "$PLUGIN/package.json" "$PLUGIN/config.schema.json" "$STORAGE/plugins/homebridge-bonaire-local/"
cp "$PLUGIN/dist/index.js" "$STORAGE/plugins/homebridge-bonaire-local/dist/"
touch "$LOG" "$HOME/Library/Logs/climate-bridge.launchd.log"
if [[ "$DEBUG" == on ]]; then
  touch "$STORAGE/bonaire-debug"
  echo "Debug log on. Turn it off when you're done: ops/install-bridge.sh --debug off"
elif [[ "$DEBUG" == off ]]; then
  rm -f "$STORAGE/bonaire-debug"
  echo "Debug log off."
fi

PLIST="$(mktemp "${TMPDIR:-/tmp}/$LABEL.XXXXXX")"
sed -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" -e "s#__STORAGE__#$STORAGE#g" \
  -e "s#__NODE_DIR__#$(dirname "$NODE")#g" -e "s#__NODE__#$NODE#g" "$HERE/$LABEL.plist" >"$PLIST"
if [[ "$MODE" == daemon ]]; then
  plutil -insert UserName -string "$(id -un)" "$PLIST"
fi
plutil -lint "$PLIST" >/dev/null

LOAD_HELP="launchctl couldn't start the service. Run ops/uninstall-bridge.sh, then this again."
if [[ "$MODE" == daemon ]]; then
  sudo install -m 644 -o root -g wheel "$PLIST" "$DAEMON_PLIST"
  sudo launchctl enable "system/$LABEL"
  sudo launchctl bootstrap system "$DAEMON_PLIST" || die "$LOAD_HELP"
  echo "Installed $DAEMON_PLIST (starts at boot, runs as $(id -un))."
else
  cp "$PLIST" "$AGENT_PLIST"
  launchctl enable "$GUI/$LABEL"
  launchctl bootstrap "$GUI" "$AGENT_PLIST" || die "$LOAD_HELP"
  echo "Installed $AGENT_PLIST (starts when you log in)."
fi
rm -f "$PLIST"

# ------------------------------------------------------------------ wait for it

URL="http://127.0.0.1:$RELAY_PORT"
echo "Waiting for the bridge to start and reach the module (up to 2 minutes)…"
code=000
started=no
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$URL/healthz" || true)"
  if [[ "$code" == 200 ]]; then
    break
  fi
  if [[ "$code" == 503 && "$started" == no ]]; then
    echo "  bridge started; waiting for the module to connect…"
    started=yes
  fi
  sleep 2
done
echo
case "$code" in
  200)
    echo "The bridge is running and talking to the module."
    ;;
  503)
    echo "The bridge is running but hasn't reached the module yet. It keeps trying by itself;"
    echo "the checks under \"Next\" below say what to look at."
    ;;
  *)
    echo "The bridge didn't start. The last lines of $LOG:"
    tail -n 25 "$LOG" | sed 's/^/  /'
    ;;
esac
echo
"$NODE" "$HERE/bridge-status.mjs" --storage "$STORAGE" --brief || true
