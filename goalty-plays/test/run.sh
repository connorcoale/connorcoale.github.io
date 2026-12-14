#!/bin/sh
# Run the test suite with whatever JavaScript engine this machine already has.
# No installs, no build step, no node_modules, no server.
#
#   ./test/run.sh              # jsc (built into macOS) if present, else node
#   ENGINE=jsc ./test/run.sh   # force one (also: node)
#
# The suite is classic scripts, so the same tests also run by opening
# test/index.html in a browser — that needs no server either.

set -eu
cd "$(dirname "$0")/.."

JSC="/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"

have() { command -v "$1" >/dev/null 2>&1; }

run_with() {
  case "$1" in
    jsc)
      [ -x "$JSC" ] || { echo "jsc not found at $JSC" >&2; exit 127; }
      echo "goalty-playmaker tests — jsc (JavaScriptCore)"
      exec "$JSC" test/run.js
      ;;
    node)
      have node || { echo "node not found" >&2; exit 127; }
      exec node test/engines/node.mjs
      ;;
    *) echo "unknown ENGINE '$1' (use jsc or node)" >&2; exit 2 ;;
  esac
}

if [ -n "${ENGINE:-}" ]; then
  run_with "$ENGINE"
fi

[ -x "$JSC" ] && run_with jsc
have node && run_with node

echo "No JavaScript engine found (looked for macOS jsc and node)." >&2
echo "You can still run the suite by opening test/index.html in a browser." >&2
exit 127
