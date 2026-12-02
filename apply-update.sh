#!/usr/bin/env bash
# Apply a QAgent update patch to your local repo and commit it as you.
#
#   ./apply-update.sh ~/Downloads/qagent-0001-something.patch          # apply + commit
#   ./apply-update.sh ~/Downloads/qagent-0001-something.patch --push   # ...and push
#
# Run it from inside your QAgent folder.
set -euo pipefail

patch="${1:?usage: ./apply-update.sh <file.patch> [--push]}"
[ -f "$patch" ] || { echo "No such file: $patch"; exit 1; }
git rev-parse --git-dir >/dev/null 2>&1 || { echo "Run this inside your QAgent folder."; exit 1; }

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "You have uncommitted changes. Commit or stash them first (git stash), then run this again."
  exit 1
fi

before=$(git rev-parse HEAD)
if ! git am --3way "$patch"; then
  echo
  echo "The update didn't apply cleanly. Nothing was committed; undoing..."
  git am --abort || true
  exit 1
fi

# Make every commit from this patch yours (your git name and email).
git rebase -q --exec 'git commit --amend --reset-author --no-edit -q' "$before"

echo
git log --format='  %h  %s' "$before"..HEAD
git diff --stat "$before" HEAD | tail -1

if [ "${2:-}" = "--push" ]; then
  git push
else
  echo
  echo "Committed locally. Push when ready: git push"
fi
