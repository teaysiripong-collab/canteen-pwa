#!/usr/bin/env bash
# Backs up the Canteen ERP database to a compressed pg_dump file and checks it can be read back.
#
#   DATABASE_URL=postgres://... scripts/backup.sh [output-dir]       (default: ./backups)
#   docker:  docker compose exec -T db pg_dump -U canteen -Fc canteen > backups/canteen-$(date +%F).dump
#
# Keeps the newest $KEEP_BACKUPS files (default 30) in the output directory and deletes older
# ones. The password stays in DATABASE_URL; it is never printed.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
out_dir="${1:-backups}"
keep="${KEEP_BACKUPS:-30}"
mkdir -p "$out_dir"
chmod 700 "$out_dir"

stamp="$(date +%Y%m%d-%H%M%S)"
file="$out_dir/canteen-$stamp.dump"
tmp="$file.partial"

pg_dump --format=custom --compress=6 --no-owner --no-privileges --dbname="$DATABASE_URL" --file="$tmp"
# A dump that pg_restore cannot list is not a backup.
pg_restore --list "$tmp" >/dev/null
mv "$tmp" "$file"
chmod 600 "$file"

sha256sum "$file" > "$file.sha256"
echo "Backup written: $file ($(du -h "$file" | cut -f1))"

# Retention: newest $keep dumps stay.
ls -1t "$out_dir"/canteen-*.dump 2>/dev/null | tail -n +"$((keep + 1))" | while read -r old; do
  rm -f -- "$old" "$old.sha256"
  echo "Removed old backup: $old"
done
