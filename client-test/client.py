# python client.py <case>...   The official Python client, with its default settings, against the fake page.
# The key is made in memory for each case and written nowhere; its address holds nothing.
import asyncio, json, os, secrets, sys
from pathlib import Path

PORT = int(os.environ.get("PORT", "8455"))
OUT = Path(__file__).resolve().parent / "results"


def only_the_fake_page(event, args):
    """No connection leaves this machine: anything but the fake page is refused here and written down."""
    if event != "socket.connect" or tuple(args[1][:2]) == ("127.0.0.1", PORT):
        return
    with open(OUT / "outside.jsonl", "a") as f:
        f.write(json.dumps({"client": "python", "host": str(args[1])}) + "\n")
    raise OSError("blocked: " + str(args[1]))


sys.addaudithook(only_the_fake_page)

from eth_account import Account
from x402 import x402Client
from x402.http.clients.httpx import x402HttpxClient
from x402.mechanisms.evm.exact import ExactEvmScheme
from x402.mechanisms.evm.signers import EthAccountSigner


async def main():
    with open(OUT / "client.jsonl", "a") as out:
        for name in sys.argv[1:]:
            client = x402Client()
            client.register("eip155:8453", ExactEvmScheme(signer=EthAccountSigner(Account.create())))
            run, calls = secrets.token_hex(6), {"other_payee": 2, "hundred_calls": 100}.get(name, 1)
            async with x402HttpxClient(client, timeout=20, trust_env=False) as http:
                for i in range(calls):
                    try:
                        r = {"status": (await http.get(f"http://127.0.0.1:{PORT}/{name}/python/{run}?v=2")).status_code}
                    except Exception as e:
                        r = {"error": f"{type(e).__name__}: {e}"[:300]}
                    out.write(json.dumps({"client": "python", "case": name, "run": run, "i": i, **r}) + "\n")


asyncio.run(main())
