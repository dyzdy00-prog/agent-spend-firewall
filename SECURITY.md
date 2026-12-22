# Security

Pre-release and not audited. Testnets only: do not put a key that holds real money under this firewall.

## What it is meant to stop

An agent that pays more, more often, or to someone other than its owner allowed. The list of what is refused is in the README under "What is enforced". The agent never holds the wallet's key: it asks the firewall, and the firewall signs or refuses.

## What it does not do

- It does not judge whether what was bought is any use.
- It does not protect the machine it runs on. Whoever can read `~/.agent-spend-firewall` has the wallet's keys (plain files, mode 0600) and the tokens.
- It is not a network service. It listens on this machine's own address and answers only to loopback host names; putting it behind a public address is outside what was tested.

## The owner console

- It opens with the admin token, one line in `admin.token`. The config holds only its sha256.
- The page keeps the token for the browser tab and nowhere else, and takes it out of the address bar. "Sign out" makes the browser forget it.
- A token that got out can be replaced: in the console under Connect while the firewall runs, or at start with `npm start -- --new-token`. The old one opens nothing from that moment. A console that still holds it is told that the token was replaced and when, so a replacement the owner did not make is noticed. Connect also says how long the token in use has been in use.
- A try with a wrong token is refused, counted, shown on the console's first page and, when an alert channel is set, sent to it. The count is kept in `admin-tries.json` next to the state file (three numbers, never a token), so stopping the firewall does not wipe it.
- A change to the rules made in the console is listed there under Changes and sent to the alert channel too, so a change the owner did not make is noticed.
- The page may talk only to the firewall that served it (Content-Security-Policy), cannot be put in a frame, and every answer of the server says so.

## Reporting a problem

If this repository's Security tab shows "Report a vulnerability", use it: the report stays private. If it does not, open an issue that says only that you have a security report, without the details, and you will be asked for them privately.

Say what you did, what you expected the firewall to refuse or keep to itself, and what happened instead. A test that fails is the best report: `test/` shows the shape.

Out of scope: anything that needs the attacker to already read the owner's files, and anything on a mainnet.
