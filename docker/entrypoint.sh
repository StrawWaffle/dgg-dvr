#!/bin/sh
# Clone the repo into the volume on first start, then run the service from it.
# The token is passed to git per command (never written to .git/config).
set -e
REPO_URL="${REPO_URL:-https://github.com/StrawWaffle/dgg-dvr.git}"
auth() { git -c credential.helper= -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f' "$@"; }
if [ ! -d /repo/.git ]; then
  auth clone -q "$REPO_URL" /repo
else
  auth -C /repo pull -q --rebase --autostash || echo "pull failed; carrying on with what is there"
fi
cd /repo
exec python -I scripts/service.py
