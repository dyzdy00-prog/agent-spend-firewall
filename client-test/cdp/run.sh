#!/bin/sh
# Coinbase's CdpX402Client against the same fake page. Once installed (npm ci --ignore-scripts, in this folder) it takes seconds.
cd "$(dirname "$0")/.." || exit 1
export PORT="${PORT:-8455}" LOG="$PWD/results/cdp-log.jsonl" CLIENTS=cdp,cdp-limits
if [ -e "$LOG" ]; then echo "results/ holds an earlier run: move its cdp-*.jsonl files away first"; exit 1; fi
node server.mjs & SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1
(cd cdp && node client.mjs 2> /dev/null) || { echo "the client stopped early"; exit 1; }
node table.mjs | tee results/CDP-TABLE.md
