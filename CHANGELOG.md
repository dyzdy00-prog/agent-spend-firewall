# Changelog

What changed for the person running the firewall. The full list is the commit history: every commit is one issue and one pull request.

Versions before 1.0 are pre-releases: testnets and practice sellers only, not for real keys or real money.

## 0.5.0 — 2026-12-25

An agent's own limit for a single payment, in plain sight, and a fix for the backup that left it out.

### Fixed

- The backup of the rules left out an agent's own limit for a single payment (`cap_usd`). An agent made again on another machine and given its limits back from such a file could pay more in one go than you had allowed, up to the limit for everyone, and nothing said so. Files saved from now on carry it. A file from an earlier version does not name the limit; restoring it leaves the limit as it is. If you restored rules from a backup, look at **Its limits** on the page of each agent that had such a limit, and save a new copy.

### The owner

- **Its limits** on an agent's page shows the agent's own limit for a single payment and lets you change it. The console did not show it before. The lower of it and the limit for everyone holds.
- A payment refused because of it says “Above this agent's own limit for a single payment”, and not that the limit for everyone was passed.
- **Another like it** makes the new agent with all of its limits in one request: it is made whole or not at all.

### The API

- `PUT /admin/agents/<id>` takes `cap_usd`.
- `POST /admin/agents` takes every limit an agent can have: also `weekly_budget_usd`, `monthly_budget_usd`, `seller_daily_budget_usd`, `hosts` and `hours`. One wrong field and nothing is created.

### The page

- The landing page and the demo console are public: https://dyzdy00-prog.github.io/agent-spend-firewall/
- The page and the README said that the agent cannot reach the key. What is true: the agent is never given it. Whoever can read the firewall's folder has the key, and an agent running as the same user on the same machine can. Keep that folder from it.

### Not in this release

- Still testnets and practice sellers only. No audit.
- The list of what a backup would change names the limit by its field name, `cap_usd`, as it does the others.

## 0.4.1 — 2026-12-25

A fix for **Another like it**, which came with 0.4.0, one for signing out, and four smaller changes.

### Fixed

- **Another like it** could make an agent with more rights than the one it was made from. The first agent's own limit for a single payment was dropped without a word; it is carried over now. And when the request that sets the sellers, the hours and the longer limits failed, the new agent was left able to pay any seller at any hour; it is now paused, and the card says what to do. If you made an agent this way with 0.4.0, look at its limits on its page. The console does not show the limit for a single payment: it is `cap_usd` under `policy.agents` in `config.json`.
- After signing out, or after the page signed itself out, an answer that was still on its way could draw the console again with what had just been put away. The token was already forgotten, so nothing could be changed from there. Such an answer is dropped now. Earlier versions have this too.

### The owner

- The first page has a card **Time ends within a day**: the agents that still pay and have less than a day left, with **One more day** beside each.
- The Agents list can be put in the order **Time ends soonest first**.

### The agent

- When less than a day of its time is left, the MCP tool `spend_report` says so and tells the agent to ask its owner now if the work needs longer.

### The landing page

- The section on time says what 0.4.0 and this release added.

### Not in this release

- Still testnets and practice sellers only. No audit.
- If the new agent cannot be paused either, the card says so and asks you to revoke it; nothing does that by itself.

## 0.4.0 — 2026-12-24

Knowing who cannot pay, and why. Ten changes since 0.3.0.

### Fixed

- The console judged an agent's hours by the browser's clock. An owner in another time zone saw **OFF HOURS** on an agent that was paying, or no mark on one that was refused. The console now goes by the firewall's clock and shows it in the hours card: “The firewall's clock says 14:05 (UTC+2).”
- The activity said “This agent is paused” for an agent whose time had ended and for one outside its hours, where **Resume** does nothing. It now says “This agent's time ended at …” or “Outside this agent's hours: 09:00–18:00 on Mon Tue Wed Thu Fri”, and a pause with an end says until when.
- Two different ends of one agent were taken for the same message by the alert channel, and the second was not sent.

### The owner

- A day before an agent's time ends the firewall sends “Ends soon: …” to the alert channel and writes it into the list of changes, once. It says nothing for an end set less than a day ahead.
- An end that passes while the firewall is stopped is told when it starts, once.
- **Another like it** on an agent's page makes a new agent with the same budgets, the sellers it may pay and its hours, under a new name and with its own token. What the first has spent, a pause and an end are not carried over.
- The two usual hours are one press each: **Working days, 09:00–18:00** and **Nights, 22:00–06:00**.
- On the Agents page, **Only those that cannot pay now** leaves the agents that are paused, past their time or outside their hours, with the reason under each name.

### Setting up

- `npm start -- --check` also says, as notes, that payments are paused and until when, which agents are paused, whose time ended or when it ends, which hours each agent has and whether it is inside them now, and this machine's clock and zone.

### The demo

- When the time of the agent you are playing ends, the demo writes it into the list of changes, as the firewall does.

### Not in this release

- Still testnets and practice sellers only. No audit.
- Hours follow the firewall machine's clock; there is no time zone setting per agent.
- The demo does not show the message a day before an end.

## 0.3.0 — 2026-12-24

Office hours, and fewer surprises. Five changes since 0.2.0.

### Hours on some days of the week

- An agent's hours can hold on some days only: untick Saturday and Sunday and it pays on working days. Hours through midnight belong to the day they started on. Over the API it is `days` inside `hours`.

### The owner

- The first page's card **Cannot pay right now** has a **Resume** button for a paused agent and **One more day** for one whose time ended.
- When an agent's time ends the firewall writes it into the list of changes and sends it to the alert channel, once.

### The agent

- While it can still pay, an agent can read until when it may pay and at which hours: `limits.endsMs` and `limits.hours` in `/report`, and two sentences from the MCP tool `spend_report`.

### The demo

- **The agent asks outside its hours** puts the agent you are playing outside its hours and has it ask to pay, so the refusal and the first page's list are there to see.

### Not in this release

- Still testnets and practice sellers only. No audit.
- Hours follow the firewall machine's clock; there is no time zone setting per agent.

## 0.2.0 — 2026-12-23

Time, and a second key. Twenty changes since 0.1.0.

### Pauses that end by themselves

- **Pause all payments** can be told to resume in 15 minutes or in an hour. The firewall resumes by itself, also when the console is closed.
- One agent can be paused the same way, from its page.

### An agent for a while, and for certain hours

- An agent can be given an end: after it nothing is signed for it until the owner gives it more time. The end can be set when the agent is created: one day, one week, 30 days.
- An agent can be given hours of the day, by the clock of the machine the firewall runs on; 22:00 to 06:00 runs through midnight. Outside them nothing is signed for it.
- A stopped agent is told why and, when the firewall knows it, from when it can pay again: in the refusal, in `/report` (`limits.why`, `limits.resumesMs`) and by the MCP tool `spend_report`.
- The first page of the console lists the agents that cannot pay right now, with the reason. The Agents list says it under each tag.

### A key that only looks

- A view-only token opens every page of the console and changes nothing; the firewall refuses whatever its holder asks to change. Made, replaced and taken away on the Connect page.
- The console shows a bar while you are looking only, and hides what would be refused. The demo can be looked at the same way.

### Running it

- `GET /healthz` answers without a token: that the firewall is up, its version, and since when.
- `npm start -- --check` reads the settings folder and says what is wrong with it, without starting anything.
- The console can sign itself out when left open: after 15 minutes, an hour, or never.
- The rules backup carries each agent's hours.

### Fixed

- A malformed `pausedAgents` in the config file was accepted without a word.
- The rules backup left out an agent's hours.
- The demo's refusals during a pause left out when it ends.

### Not in this release

- Still testnets and practice sellers only. No audit.
- Hours follow the firewall machine's clock; there is no time zone setting per agent.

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
