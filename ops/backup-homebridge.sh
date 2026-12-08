#!/usr/bin/env bash
# Nightly backup of Homebridge storage (pairing keys, cached accessories, config, plugin state).
# Losing pairing data means re-pairing the bridge and rebuilding every automation.
#
# Usage: ops/backup-homebridge.sh <homebridge-storage-dir> <backup-dir> [keep-days]
#   Pi (official image):  ops/backup-homebridge.sh /var/lib/homebridge /mnt/nas/backups/homebridge
#   Mac (hb-service):     ops/backup-homebridge.sh ~/.homebridge /Volumes/backups/homebridge
#
# Cron (Pi), 03:17 nightly:
#   17 3 * * * /home/pi/bonaire-homekit/ops/backup-homebridge.sh /var/lib/homebridge /mnt/nas/backups/homebridge
set -euo pipefail
# The archives hold the HomeKit pairing keys and setup code: readable by this user only.
umask 077

STORAGE="${1:?homebridge storage dir}"
DEST="${2:?backup dir}"
KEEP_DAYS="${3:-14}"

[[ -d "$STORAGE" ]] || { echo "no such storage dir: $STORAGE" >&2; exit 1; }
mkdir -p "$DEST"

STAMP="$(date +%Y%m%d-%H%M)"
ARCHIVE="$DEST/homebridge-$STAMP.tar.gz"
ITEMS=()
for item in config.json persist accessories bonaire-local .uix-secrets .uix-hb-service-homebridge-startup.json; do
  [[ -e "$STORAGE/$item" ]] && ITEMS+=("$item")
done
[[ ${#ITEMS[@]} -gt 0 ]] || { echo "nothing to back up in $STORAGE" >&2; exit 1; }

tar -czf "$ARCHIVE.partial" -C "$STORAGE" "${ITEMS[@]}"
mv "$ARCHIVE.partial" "$ARCHIVE"
find "$DEST" -maxdepth 1 -name 'homebridge-*.tar.gz' -mtime +"$KEEP_DAYS" -print -delete
echo "backed up ${ITEMS[*]} → $ARCHIVE"

# Restore (stop Homebridge first):
#   tar -xzf homebridge-YYYYmmdd-HHMM.tar.gz -C /var/lib/homebridge
