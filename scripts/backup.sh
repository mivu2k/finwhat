#!/usr/bin/env bash
# Database + uploaded files backup. Keeps the last 14 of each in ./backups (override with BACKUP_DIR).
#   npm run backup            make a backup, then check it
#   npm run backup -- --restore backups/db-2026-12-03_0300.sql.gz   load a backup into the database (asks first)
# Schedule it daily, e.g. crontab:  0 3 * * *  cd /path/to/app && npm run backup >> backups/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
url="${DATABASE_URL:?DATABASE_URL is not set}"
re='^mysql://([^:]+):([^@]*)@([^:/]+):?([0-9]*)/(.+)$'
[[ "$url" =~ $re ]] || { echo "DATABASE_URL is not a mysql:// URL (SQLite: copy the .db file instead)"; exit 1; }
user="${BASH_REMATCH[1]}"; host="${BASH_REMATCH[3]}"; port="${BASH_REMATCH[4]:-3306}"; db="${BASH_REMATCH[5]}"
export MYSQL_PWD="${BASH_REMATCH[2]}" # passed to mysql through the environment, never on the command line
dir="${BACKUP_DIR:-backups}"; mkdir -p "$dir"

if [ "${1:-}" = "--restore" ]; then
  f="${2:?give the .sql.gz file to restore}"
  gzip -t "$f"
  read -r -p "This replaces every table in '$db' on $host with $f. Type the database name to continue: " ok
  [ "$ok" = "$db" ] || { echo "Cancelled."; exit 1; }
  gunzip -c "$f" | mysql -h "$host" -P "$port" -u "$user" "$db"
  echo "Restored $f into $db."; exit 0
fi

stamp="$(date +%Y-%m-%d_%H%M)"
out="$dir/db-$stamp.sql.gz"
mysqldump -h "$host" -P "$port" -u "$user" --single-transaction --routines --no-tablespaces "$db" | gzip -9 > "$out"
uploads="${UPLOAD_DIR:-server/uploads}"
[ -d "$uploads" ] && tar -czf "$dir/files-$stamp.tar.gz" -C "$(dirname "$uploads")" "$(basename "$uploads")"

# check what was written: the archive is intact and holds the core tables and their rows
gzip -t "$out"
tables=$(gunzip -c "$out" | grep -o 'CREATE TABLE `[a-z_]*`' || true) # read it whole: grep -q would cut the pipe short
for t in users workspaces channels threads thread_messages attachments payments; do
  grep -q "\`$t\`" <<<"$tables" || { echo "Backup check FAILED: table $t missing in $out"; exit 1; }
done
rows=$(gunzip -c "$out" | grep -c '^INSERT INTO `threads`' || true)
echo "Backup OK: $out ($(du -h "$out" | cut -f1), threads data: $rows insert block(s))${uploads:+, files: $dir/files-$stamp.tar.gz}"

# keep the newest 14 of each kind
ls -1t "$dir"/db-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm --
ls -1t "$dir"/files-*.tar.gz 2>/dev/null | tail -n +15 | xargs -r rm --
