#!/usr/bin/env bash
# Prints the preview alias for a branch: lowercase, non-alphanumerics -> "-",
# collapsed and trimmed, starting with a letter. Wrangler serves it at
# <alias>-<worker>.<subdomain>.workers.dev, so alias + "-" + worker name must
# fit a 63-char DNS label (wrangler's own MAX_DNS_LABEL_LENGTH). Too long ->
# truncated with a 4-hex hash of the branch name so long names stay unique.
# Usage: preview-alias.sh <branch> [worker-name]
set -euo pipefail
export LC_ALL=C

branch="${1:?branch name required}"
worker="${2:-paperate-preview}"
max=$((63 - ${#worker} - 1))

slug=$(printf '%s' "$branch" | tr '[:upper:]' '[:lower:]' \
  | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')
[ -n "$slug" ] || slug="branch"
case "$slug" in [a-z]*) ;; *) slug="b-$slug" ;; esac

if [ "${#slug}" -gt "$max" ]; then
  hash=$(printf '%s' "$branch" | sha256sum | cut -c1-4)
  slug="$(printf '%s' "${slug:0:$((max - 5))}" | sed -E 's/-+$//')-$hash"
fi

printf '%s\n' "$slug"
