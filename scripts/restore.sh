#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh. This REPLACES every table in the target database.
#
#   DATABASE_URL=postgres://.../canteen scripts/restore.sh backups/canteen-20261206-020000.dump canteen
#
# The second argument must repeat the target database's name, so a restore cannot hit the wrong
# database by accident. Before anything is changed the current contents are saved with
# backup.sh into backups/pre-restore/, and the restore runs in one transaction: if any step
# fails, the database is left exactly as it was.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is not set}"
dump="${1:?usage: restore.sh <file.dump> <database-name>}"
confirm="${2:?repeat the target database name as the second argument}"

[ -f "$dump" ] || { echo "No such file: $dump" >&2; exit 1; }
if [ -f "$dump.sha256" ]; then
  sha256sum --check --quiet "$dump.sha256" || { echo "Checksum mismatch: $dump is damaged" >&2; exit 1; }
fi
pg_restore --list "$dump" >/dev/null || { echo "$dump is not a readable pg_dump file" >&2; exit 1; }

target="$(psql "$DATABASE_URL" -Atc 'select current_database()')"
if [ "$confirm" != "$target" ]; then
  echo "Refusing: DATABASE_URL points at \"$target\" but you typed \"$confirm\"." >&2
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
echo "Saving the current contents of \"$target\" first..."
"$here/backup.sh" backups/pre-restore

echo "Restoring $dump into \"$target\"..."
pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction \
  --exit-on-error --dbname="$DATABASE_URL" "$dump"
echo "Restore complete. Check the app (/api/health) and the latest bills before letting people back in."
