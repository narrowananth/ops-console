#!/bin/sh
# Moves origin's `site` branch, which Cloudflare builds opsconsole.org from, to the commit scripts/site-branch.mjs names.
set -eu
released=$(gh release view --repo "$GITHUB_REPOSITORY" --json tagName -q .tagName)
next=$(node scripts/site-branch.mjs "$released")
if [ -z "$next" ]; then
  echo "The site shows all it may: the rest waits for a release after $released."
  exit 0
fi
git push origin "$next:refs/heads/site"
