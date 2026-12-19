#!/usr/bin/env bash
# Back up the Postgres database to a compressed file and keep the newest N copies.
#
#   DATABASE_URL=postgresql://user:pass@host/db ./scripts/backup.sh [backup-dir] [keep]
#
# Defaults: ./backups, keep 14. Run it daily from cron or your host's scheduler, and copy the files somewhere
# OTHER than the machine the database runs on. A backup that lives next to the data it protects is not a backup.
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to the database you want to back up}"
DIR="${1:-./backups}"
KEEP="${2:-14}"

command -v pg_dump >/dev/null || { echo "pg_dump not found. Install the PostgreSQL client tools." >&2; exit 1; }

mkdir -p "$DIR"
chmod 700 "$DIR"                       # the dump contains password hashes and player data
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/rpg-$STAMP.sql.gz"

pg_dump --no-owner --no-privileges "$DATABASE_URL" | gzip -9 > "$OUT.partial"
mv "$OUT.partial" "$OUT"               # only a COMPLETE dump ever gets the final name
chmod 600 "$OUT"
echo "Backup written: $OUT ($(du -h "$OUT" | cut -f1))"

# keep the newest $KEEP, delete the rest
ls -1t "$DIR"/rpg-*.sql.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f -- "$old" && echo "Removed old backup: $old"
done
