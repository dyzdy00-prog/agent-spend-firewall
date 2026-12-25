#!/bin/sh
# Every client against every case, side by side; about ten seconds once installed. Then the table.
cd "$(dirname "$0")" || exit 1
export PORT="${PORT:-8455}"
if [ -e results/log.jsonl ]; then echo "results/ holds an earlier run: move its .jsonl files away first"; exit 1; fi
mkdir -p results
node server.mjs & SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1
V2="basic million over_cap under_cap ten_years other_payee cheap_elsewhere_099 cheap_elsewhere_500 unknown_token asks_again no_delivery hundred_calls"
node client.mjs fetch $V2 & A=$!
node client.mjs axios $V2 & B=$!
"${PYTHON:-.venv/bin/python}" client.py $V2 & C=$!
node client.mjs fetch-v1 $V2 under_cap_v1 hundred_calls_v1 & D=$!
wait $A && wait $B && wait $C && wait $D || { echo "a client stopped early"; exit 1; }
node table.mjs | tee results/TABLE.md
