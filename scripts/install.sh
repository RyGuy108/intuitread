#!/bin/bash
# Sets up IntuitRead on a fresh Ubuntu server of its own. Run it there as root:
#   bash <(curl -fsSL https://raw.githubusercontent.com/RyGuy108/intuitread/main/scripts/install.sh)
# Running it again brings the app up to date and leaves the settings as they are.
set -euo pipefail

folder=/opt/intuitread
backups=/var/backups/intuitread

[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
command -v apt-get >/dev/null || { echo "This is for Ubuntu." >&2; exit 1; }

echo "Installing Docker and a firewall…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq git ufw openssl cron unattended-upgrades >/dev/null
command -v docker >/dev/null || apt-get install -yq docker.io docker-buildx docker-compose-v2 >/dev/null
systemctl enable --now docker cron
for port in 22 80 443; do ufw allow "$port/tcp" >/dev/null; done
ufw --force enable >/dev/null

if [ -d "$folder/.git" ]; then
  git -C "$folder" pull --ff-only
else
  git clone --branch "${BRANCH:-main}" https://github.com/RyGuy108/intuitread.git "$folder"
fi
cd "$folder"

fresh=
if [ ! -f .env ]; then
  fresh=yes
  echo
  read -rp "The domain that points to this server, such as read.example.org: " domain
  read -rp "Your email address: " email
  read -rsp "Your Anthropic API key (it is not shown while you paste it): " key
  echo
  [ -n "$domain" ] && [ -n "$email" ] || { echo "Both the domain and the email address are needed." >&2; exit 1; }
  # Only root can read the settings.
  (
    umask 077
    printf 'DOMAIN=%s\nPOSTGRES_PASSWORD=%s\nANTHROPIC_API_KEY=%s\nSIGN_UPS=invited\n' \
      "$domain" "$(openssl rand -hex 32)" "$key" >.env
  )
fi

# Encrypts the API keys that teams add. Copies set up before there were any get theirs here.
if ! grep -q '^TEAM_KEYS_SECRET=' .env; then
  printf '\nTEAM_KEYS_SECRET=%s\n' "$(openssl rand -hex 32)" >>.env
fi

prod() { docker compose -f docker-compose.production.yml "$@"; }

echo "Building and starting IntuitRead. The first time takes several minutes…"
# Also the newest Caddy, PostgreSQL, Python and Node of the versions we use, for their security fixes.
prod pull -q --ignore-buildable
prod build -q --pull
prod up -d --wait

# Every night at 3:15, keeping two weeks. They are on this server only, so copy them elsewhere too.
mkdir -p "$backups"
cat >/etc/cron.d/intuitread-backup <<CRON
15 3 * * * root $folder/scripts/backup.sh $backups >/dev/null && find $backups -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -r {} +
CRON

echo
if [ -n "$fresh" ]; then
  prod exec -T backend python -m app.invite "$email"
else
  echo "IntuitRead is up to date."
fi
