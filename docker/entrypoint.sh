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
# data/transcripts is a private repo of its own (dgg-dvr-transcripts, next to REPO_URL), cloned
# into the git-ignored folder. The Forgejo login /repo uses (.git/forgejo-auth.inc) is shared.
T=/repo/data/transcripts
TRANSCRIPTS_URL="${TRANSCRIPTS_URL:-${REPO_URL%dgg-dvr.git}dgg-dvr-transcripts.git}"
inc=""; [ -f /repo/.git/forgejo-auth.inc ] && inc="-c include.path=/repo/.git/forgejo-auth.inc"
if [ ! -d "$T/.git" ]; then
  if [ -d "$T" ] && [ -n "$(ls -A "$T")" ]; then
    echo "data/transcripts has files but isn't a clone of $TRANSCRIPTS_URL; leaving it (see README)"
  else
    auth $inc clone -q "$TRANSCRIPTS_URL" "$T" && { [ -z "$inc" ] || git -C "$T" config include.path /repo/.git/forgejo-auth.inc; }
  fi
fi
cd /repo
exec python -I scripts/service.py
