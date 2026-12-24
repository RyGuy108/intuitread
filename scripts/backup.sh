#!/bin/sh
# Saves everything in a hosted IntuitRead, the database and the PDFs, as two files in a folder.
#   scripts/backup.sh /path/to/backups
# Copy the folder to another place too: a backup on the same server is lost with it.
set -eu
[ $# -eq 1 ] || { echo "Usage: $0 <folder>" >&2; exit 2; }

compose="docker compose -f $(dirname "$0")/../docker-compose.production.yml"
into="$1/$(date -u +%Y-%m-%dT%H%M%SZ)"
mkdir -p "$into"
chmod 700 "$into"

$compose exec -T database pg_dump -U intuitread --format=custom intuitread > "$into/database.dump"
$compose exec -T backend tar -C /data/pdfs -cz . > "$into/files.tar.gz"
echo "Saved in $into"
