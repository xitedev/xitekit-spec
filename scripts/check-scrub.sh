#!/bin/sh
# Forbidden-term scrub: private names never enter this public repository.
# Fragments are joined at runtime so the tokens never appear as literals in-tree.
set -u
a='price'; b='core'; c='a2'; d='0'; e='alli'; f='ss'; g='unimo'; h='btel'; i='cata'; j='loh'; k='node'; l='2'
pattern="\\b${a}${b}\\b|\\b${c}${d}\\b|\\b${e}${f}\\b|\\b${g}${h}\\b|\\b${i}${j}\\b|\\b${k}${l}\\b"
command -v rg >/dev/null 2>&1 || { echo "scrub: ripgrep (rg) is missing" >&2; exit 2; }
rg -i -n --hidden --glob '!.git/**' --glob '!node_modules/**' "${pattern}" "${1:-.}"
status=$?
if [ "${status}" -eq 1 ]; then echo "scrub: clean"; exit 0; fi
if [ "${status}" -eq 0 ]; then echo "scrub: forbidden terms found" >&2; exit 1; fi
echo "scrub: rg failed with status ${status}" >&2
exit "${status}"
