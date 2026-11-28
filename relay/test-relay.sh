#!/usr/bin/env bash
# Check the bridge's relay API: post a fake reading (unless --state-only) and show each room's age.
# Usage: relay/test-relay.sh [--state-only] [room] [temperature]
#   Reads RELAY_TOKEN and BRIDGE_URL from the environment or ../.env
#   (BRIDGE_URL defaults to http://127.0.0.1:8587).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "$HERE/../.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$HERE/../.env"
  set +a
fi
BRIDGE_URL="${BRIDGE_URL:-http://127.0.0.1:8587}"
: "${RELAY_TOKEN:?Set RELAY_TOKEN (in .env or the environment)}"

STATE_ONLY=0
if [[ "${1:-}" == "--state-only" ]]; then STATE_ONLY=1; shift; fi
ROOM="${1:-lounge}"
TEMP="${2:-20.5}"

if [[ "$STATE_ONLY" -eq 0 ]]; then
  echo "POST $BRIDGE_URL/api/v1/sensors/$ROOM  temperature=$TEMP"
  curl -sS -X POST "$BRIDGE_URL/api/v1/sensors/$ROOM" \
    -H "Authorization: Bearer $RELAY_TOKEN" \
    -H "Content-Type: application/json" \
    --data "{\"temperature\": \"${TEMP}°C\", \"humidity\": \"50%\"}"
  echo
fi

echo "GET $BRIDGE_URL/api/v1/state"
STATE="$(curl -sS "$BRIDGE_URL/api/v1/state" -H "Authorization: Bearer $RELAY_TOKEN")"
if command -v python3 >/dev/null 2>&1; then
  python3 - "$STATE" <<'PY'
import json, sys
s = json.loads(sys.argv[1])
print(f"link healthy: {s['link']['healthy']}   relay fresh: {s['relayFresh']}   target: {s['targetC']} °C   source: {s['source']}")
for r in s.get("rooms", []):
    age = "never" if r.get("ageSec") is None else f"{r['ageSec']} s ago"
    print(f"  {r['id']:<12} {str(r.get('temperatureC', '—')):>6} °C   {age}{'' if r.get('fresh') else '   (stale)'}")
c = s.get("comfort") or {}
if c:
    print(f"comfort: setpoint {c.get('setpointC')} °C  Δ {c.get('deltaC')}  trim {c.get('trim')}  capped {c.get('capped')}")
PY
else
  echo "$STATE"
fi
