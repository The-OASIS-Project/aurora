#!/bin/bash
#
# Install the tracked hooks into this clone's .git/hooks.  Re-run after a fresh
# clone to (re)activate them (git never installs hooks from a clone
# automatically).
#
# pre-commit runs ./pre-commit.local.hook if present (a gitignored,
# per-developer extension - e.g. the personal-name PII filter).  pre-push runs
# the quick CI checks when the pushed commits change code, then
# ./pre-push.local.hook if present.
#

cd "$(git rev-parse --show-toplevel)" || exit 1

hooks=$(git rev-parse --git-path hooks)
for h in pre-commit pre-push; do
   cp "$h.hook" "$hooks/$h"
   chmod +x "$hooks/$h"
   echo "Installed $hooks/$h"
done
if [ -x "./pre-commit.local.hook" ]; then
   echo "Local extension ./pre-commit.local.hook is present and will run."
else
   echo "No ./pre-commit.local.hook found (the local PII filter). It is optional and gitignored."
fi
