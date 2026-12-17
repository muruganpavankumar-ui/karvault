#!/bin/sh
# KarVault pre-push QA gate. Install once:
#   cp qa/pre-push.sh .git/hooks/pre-push && chmod +x .git/hooks/pre-push
# Blocks the push if any QA scenario fails.
set -e
cd "$(git rev-parse --show-toplevel)"
echo "Running KarVault QA before push…"
npm test
