#!/usr/bin/env bash
# Pre-commit guard for a public repository.
#  1. Refuses staging a private twin: any file X for which X.dist exists.
#  2. Scans staged content (or, with --all, every tracked + unignored file) for
#     secret-shaped strings (gitleaks when installed, else built-in patterns)
#     and for private patterns listed OUTSIDE the repo in
#     ${MEMEX_PRIVATE_PATTERNS:-~/.config/memex/private-patterns}.
# Install: ln -s ../../scripts/check-private.sh .git/hooks/pre-commit
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
mode=${1:-staged}
if [[ $mode == --all ]]; then
  mapfile -t files < <(git ls-files --cached --others --exclude-standard)
else
  mapfile -t files < <(git diff --cached --name-only --diff-filter=ACMR)
fi
fail=0
for f in "${files[@]}"; do
  [[ -e "$f.dist" ]] && { echo "BLOCK private twin staged: $f (public version is $f.dist)"; fail=1; }
done
content() { if [[ $mode == --all ]]; then cat -- "$1"; else git show ":$1"; fi; }
builtin_secret='(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|[0-9]{8,10}:AA[A-Za-z0-9_-]{30,})'
patfile=${MEMEX_PRIVATE_PATTERNS:-$HOME/.config/memex/private-patterns}
pats=()
[[ -r $patfile ]] && mapfile -t pats < <(grep -v -E '^\s*(#|$)' "$patfile")
[[ ${#pats[@]} -eq 0 ]] && echo "warning: no private-pattern list at $patfile"
for f in "${files[@]}"; do
  [[ -f "$f" ]] || continue
  [[ $f == scripts/check-private.sh ]] && continue
  c=$(content "$f" 2>/dev/null) || continue
  if grep -q -E "$builtin_secret" <<<"$c"; then echo "BLOCK secret-shaped string in $f"; fail=1; fi
  for p in "${pats[@]}"; do
    if grep -q -i -E -- "$p" <<<"$c"; then echo "BLOCK private pattern /$p/ in $f"; fail=1; fi
  done
done
if command -v gitleaks >/dev/null; then
  if [[ $mode == --all ]]; then gitleaks dir --no-banner . || fail=1
  else gitleaks git --staged --no-banner . || fail=1; fi
fi
exit $fail
