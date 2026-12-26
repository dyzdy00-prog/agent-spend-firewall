# What do x402 clients sign by default?

A fake paid page on `127.0.0.1` that always describes itself as "$0.01 per call" and asks for something else, and four clients with their default settings: `@x402/fetch`, `@x402/axios`, the Python `x402`, and the older `x402-fetch` (protocol v1). It writes down what each of them signed.

Nothing is paid. The keys are made in memory, hold nothing and are written nowhere. The page settles nothing, and each client may connect to the fake page only: any other connection is refused and written to `results/outside.jsonl` (there is no such file here, because none was tried).

The write-up: https://dyzdy00-prog.github.io/agent-spend-firewall/what-clients-sign/

## Run it

Node 23.6 or newer and Python 3.12, on macOS or Linux.

```
npm ci --ignore-scripts
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
mkdir earlier && mv results/*.jsonl earlier/
./run.sh
```

To try newer clients, change the versions in `package.json` and `requirements.txt`.

## Try your own client

```
node yours.mjs
```

It needs no install. It starts the same fake page, lists the addresses to fetch and says what your client signed at each. Ctrl+C prints a table you can paste into [an issue](https://github.com/dyzdy00-prog/agent-spend-firewall/issues/new?template=tried.yml). Use a throwaway key.

## Coinbase's client

```
cd cdp && npm ci --ignore-scripts && cd ..
mkdir -p earlier && mv results/cdp-*.jsonl earlier/
./cdp/run.sh
```

`CdpX402Client`, as it comes and with its spend limits switched on. It needs a Coinbase account for its key. `cdp/client.mjs` replaces the two calls that fetch the wallets, so a key made in memory signs. The payment code is unchanged; without a real account the client also has no Coinbase RPC address. What Coinbase's servers would refuse is therefore not measured.

## What is here

| File | What it is |
|---|---|
| `server.mjs` | the fake page; `CASES` lists what it asks for |
| `client.mjs`, `client.py` | the clients |
| `yours.mjs` | the fake page for a client of your own |
| `table.mjs` | counts the log |
| `check-402.mjs` | 84 made-up 402 answers: is the page [check-402](../docs/check-402/index.html) right about what the installed client signs? `node check-402.mjs` |
| `budget.mjs`, `budget-check.mjs` | a 24-hour budget added through the client's own hook, and a run of it against the fake page: `node budget-check.mjs` |
| `validity.mjs` | a limit on how long a signature stays valid, through the same hook; `budget-check.mjs` runs it too |
| `cdp/` | the test of Coinbase's client; its results are the `results/cdp-*.jsonl` files and `results/CDP-TABLE.md`, 26 December 2026 |
| `results/log.jsonl` | what was asked and what was signed, 25 December 2026; signatures are left out |
| `results/client.jsonl` | what each call returned to its caller |
| `results/TABLE.md` | the table |

A signed authorization is not lost money: this measures what a client agrees to sign. The page does not check the signatures.
