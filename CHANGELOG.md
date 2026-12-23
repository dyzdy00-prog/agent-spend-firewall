# Changelog

What changed for the person running the firewall. The full list is the commit history: every commit is one issue and one pull request.

Versions before 1.0 are pre-releases: testnets and practice sellers only, not for real keys or real money.

## 0.1.0 — 2026-12-23

The first tagged pre-release. Work began on 2026-11-17.

### The firewall

- Policy sits outside the agent: a payment over x402 is checked against the owner's rules before anything is signed.
- Limits per payment, per hour, per day, per week and per month, for one agent and for all agents together.
- Limits for one seller: most per hour and per day, a daily limit of its own, an agent's daily limit for any one seller, and a block by name.
- A listed price is the ceiling: a seller that asks more than it listed is refused before signing.
- Protection between payments: a limit for a seller never paid before, a memory of prices, and sellers that take the money and send nothing.
- A stop switch for all payments, a pause for one agent, and a pause the firewall sets by itself for an agent refused again and again.
- Approvals: a payment can wait for the owner's answer, for as long as the owner chooses.
- An agent can ask what it may pay right now, before it tries. Overlapping requests are paid for once.
- A payment whose bookkeeping fails afterwards is still answered as paid and not delivered, not as an error.

### The console

- Overview, Activity, Agents, Sellers, Approvals, Report and Connect pages, with a first screen for a firewall no agent has used yet.
- Every rule can be set from the console; every change is kept with its old and new value and can be put back.
- Rules can be saved to a file and restored, with a preview of what would change.
- A report for any period, next to the period before it, as a page, a PDF and a CSV: what was paid, what was refused and by which rule, and how close agents and sellers came to their limits.
- Search in the decision log of the last 30 days; a page for each agent and each seller with its week next to the week before.
- A dark theme, keyboard shortcuts, phone widths down to 320, names for screen readers, and a page that says what it needs when JavaScript is off.
- The console says when the firewall has stopped answering or is answering slowly.

### Alerts

- An alert channel (a Discord webhook, a Telegram bot or any https webhook) for the owner, and one for a single agent.
- The owner chooses which kinds of alert and which regular summaries are sent; quiet hours hold events and tell them in one message afterwards.
- An alert that cannot be delivered is sent once more; the console shows what every alert says, word for word, and keeps a log of what was sent.
- The owner is told when a seller charges more than last time, and when the rules or the alert settings change.

### Ready-made agents

- Researcher, Shopper and Watcher: practice agents that buy from practice or testnet sellers through the firewall.
- Schedules run them on a timer; their history survives a restart; a watch has its own page with every look and what it cost.

### The owner's door

- The console is behind an admin token. It can be replaced at start or from the console while the firewall runs.
- Tries with a wrong token are counted, kept across a restart, shown on the Connect page and sent to the alert channel.
- A console whose token was replaced elsewhere is told that, and when. The Connect page says how long the token has been in use.
- The console can be signed out of, and the browser lets go of the token.

### Pages

- A landing page that runs the current policy code in the browser, with recordings and a sample report.
- A demo console with two weeks of history, and a panel that shows what happens when the firewall has trouble.

### Known limits

See "Limits and open issues" in [README.md](README.md) and "What it does not do" in [SECURITY.md](SECURITY.md).
