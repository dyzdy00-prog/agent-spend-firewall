# agent-spend-firewall

A spend firewall for AI agents that pay over [x402](https://github.com/x402-foundation/x402). The signing key and the spending rules live in a separate process and are never given to the agent. Its files have to be kept from the agent too: whoever can read them has the key ([SECURITY.md](SECURITY.md)).

**Status: MVP on testnets (Base Sepolia, Solana devnet). Pre-release, no audit. Do not use with real keys or real money.**

**[See the page](https://dyzdy00-prog.github.io/agent-spend-firewall/)** · **[Try the demo console](https://dyzdy00-prog.github.io/agent-spend-firewall/console/index.html)**: it runs in your browser, with example data; nothing is paid.

<img src="docs/shots/overview.jpg" width="760" alt="The owner console: two agents, the firewall between them and the sellers; $0.05 spent, $5.01 stopped, one payment waiting for approval, two watches">

The owner console, here with the demo data from `docs/console/`. More screens: [approvals](docs/shots/approvals.jpg) · [agents](docs/shots/agents.jpg) · [rules](docs/shots/rules.jpg) · [sellers](docs/shots/sellers.jpg) · [a watch](docs/shots/watch.jpg) · [report](docs/shots/report.jpg).

## The problem

The official x402 client caps a single payment at $1 by default. It does not limit what an agent spends over time, how long a signed authorization stays valid, or who gets paid. In our measurements the default client signed 100 authorizations of $0.99 for a page that advertised $0.01 per call, and signed an authorization valid for ten years ([what we measured](https://dyzdy00-prog.github.io/agent-spend-firewall/what-clients-sign/), [the test and its log](client-test/)). Any limit that lives inside the agent can be removed by a compromised agent.

## How it works

```
 agent (token only, no key)
    |  MCP tool fetch_paid_resource(url)   or   POST /fetch
    v
 +-------------------- firewall process (holds the keys) --------------------+
 |  fetch URL -> 402  ->  reader  ->  policy  ->  state  ->  guarded signer  |
 |                        (exact      (caps,      (spend     (signs only what|
 |                         bytes)      rules)      history)   gate allowed)  |
 +---------------------------------------------------------------------------+
    |  signed payment header, retry
    v
 seller / facilitator (the x402 service that settles a payment on chain)
```

The agent sends a URL and a bearer token. The firewall fetches it, and on a 402 reads the exact bytes it is about to sign (EIP-712 typed data on EVM, the transaction message on Solana), checks them against the owner's policy and its own spend history, and only then signs. The key never leaves the firewall. Every decision is written to an append-only log (no keys, tokens, URL paths or bodies).

## What is enforced

A payment is refused, and nothing is signed, when:

- it is above the per-payment cap, or below the minimum amount;
- the agent, the host, or everyone together would exceed the budget for the rolling window;
- the payee is not on the allowlist, or differs from the payee first paid on that host (pinning);
- the authorization would stay valid longer than the validity limit;
- the same authorization is presented twice (replay), or too many signatures were made in the window;
- the host already took money without delivering (blocked after N undelivered paid requests);
- the URL resolves to a loopback, private, link-local or other internal address (SSRF guard, checked on the connection itself) or redirects;
- the bytes do not match the payment requirements, carry an unknown instruction, a durable nonce, or are not from the guarded wallet;
- it is not x402 v2 `exact` on Base Sepolia or Solana devnet, or the asset is not on the list.

## Quick start

Needs Node 23.6 or newer.

```
git clone https://github.com/dyzdy00-prog/agent-spend-firewall
cd agent-spend-firewall
npm ci --ignore-scripts
npm start
```

`npm start` is the whole setup. On the first run it creates a private settings folder (`~/.agent-spend-firewall`: config, a testnet wallet, one agent token and one admin token, all mode 0600), starts the firewall on `127.0.0.1:8402` and opens the owner console in your browser, already signed in. The terminal prints the wallet address to fund with free test USDC and the exact `claude mcp add` line for your paths. Later runs reuse the same folder and change nothing in it.

`npm start -- --practice` also starts a local practice seller and, the first time, runs a demo agent against it, so the console shows real decisions straight away: a price above the cap, a seller that swaps its wallet, a seller that takes the payment and returns nothing. While it runs, the console has a Practice panel: buttons that ask as one of your agents (an ordinary purchase, the same one again, a $0.04 dataset that waits for your approval, a runaway loop, a seller that asks twice as much the second time, a metadata address), so you can try every rule by hand. Practice purchases are signed by your firewall for real and accepted by a practice facilitator on your machine, so no money moves and no test USDC is needed; the console says so in its header. `npm start -- --practice --onchain` settles them on Base Sepolia through the public facilitator instead (the wallet then needs test USDC, and that facilitator fails now and then). `npm start -- --no-open` skips the browser. `npm start -- --new-token` replaces the admin token first.

### The scripted demo

`npm run demo` runs the same scenarios in a throwaway folder and prints a summary. The first run creates a testnet key and prints the payer address. Fund it with free test USDC (Base Sepolia) at https://faucet.circle.com, then run `npm run demo` again. The demo starts a local seller and the firewall, runs a demo agent through nine scenarios plus a budget burst, and prints a summary with explorer links. It spends at most $0.10 of test USDC. `npm run demo -- --keep` leaves the seller and firewall running; the dashboard is at http://127.0.0.1:8402/. Manual setup and Solana: `bench/README.md`.

## What the console does

Everything below is in the owner console at `/app`. The demo console in `docs/console/` shows the same screens with pretend data. Its side panel leads to a busier firm (`?many`: twelve agents, over twenty sellers) and back, and so does the landing page under the live console: long lists are a different console to look at.

- [Limits](#limits): what may be spent, per payment, hour, day, week and month, per agent and per seller; pausing; what waits for your answer
- [Ready-made agents](#ready-made-agents): Researcher, Shopper and Watcher, schedules, run history, live testnet sellers
- [Alerts](#alerts): where messages go, which kinds, the summaries, quiet hours
- [Records](#records): the report, search, week-on-week tables, what each seller charges, what was changed
- [Getting around](#getting-around): connecting an agent, an agent's time, hours and pauses, the view-only token, the first screen, keys, the dark theme

### Limits

Daily limits: an agent's budget is a rolling window (an hour by default) and refills as time moves on, so an agent that works around the clock can spend one budget after another. A **daily limit** counts everything paid in the last 24 hours and does not refill: set one for all agents together in Rules (`policy.daily_budget_usd`) and one per agent on the agent's page (`policy.agents.<id>.daily_budget_usd`). A payment that would pass it is refused with `DAILY_BUDGET`. An agent's limits can be changed on its page at any time; its token stays the same.

Weekly and monthly limits: **Most per week and per month** in Rules (`policy.weekly_budget_usd`, `policy.monthly_budget_usd`) count all agents together over the last 7 and the last 30 days; a payment past either is refused with `LONG_BUDGET`. While one is set, spending is remembered that long. One agent can have its own week and month too (`policy.agents.<id>.weekly_budget_usd`, `monthly_budget_usd`), on its page under Its limits.

Seller limits: **Most to one seller** in Rules caps what any single seller can be paid, all agents together, per hour (`policy.host_budget_usd`) and in any 24 hours (`policy.host_daily_budget_usd`). Without it one address can take the whole budget, hour after hour. A payment past either is refused with `HOST_BUDGET`.

The same limits as another agent: on an agent’s page, “Fill in its limits” puts another agent’s hourly, daily, weekly and monthly limits into the fields. Nothing changes until you press Save; the list of sellers is not copied.

One seller's own rules: on a seller's page, **Your rules for this seller** sets an hourly and a daily limit for that seller alone (each replaces the general per-seller limit for it, higher or lower) or blocks it, so no agent can pay it until you unblock it (`PUT /admin/sellers/<host>` with `budget_usd`, `daily_budget_usd` and `blocked`; `policy.sellers` in the config). The Sellers page lists every seller with a rule of its own, with Unblock and Clear, and can block a seller by name before any agent has asked it.

One agent, one seller: an agent's page, **Its limits**, has a fifth field, “to any one seller per day” (`seller_daily_budget_usd`): the most that agent may pay a single seller in 24 hours, so it cannot pour its whole day into one address. Other agents and other sellers are not counted.

A seller's page lists the agents that paid it in the last 24 hours (**Agents that paid it**), with each one's share, the total against the daily limit that holds for this seller, and each agent's own limit for one seller.

An agent's page lists what it paid each seller in the last 24 hours (**Paid to each seller**), with a bar against its limit for one seller when it has one.

Sellers one agent may pay: on the agent's page, **Sellers it may pay** lists the sellers that agent is for (`policy.agents.<id>.hosts`, `PUT /admin/agents/<id>` with `hosts`). A payment to anyone else is refused with `HOST` before signing. Empty means any seller the other rules allow.

Protection between payments (Rules in the console, both off until you turn them on): **first payments to a new seller** are limited to a small amount until that seller delivers once, after which your ordinary limit applies (`policy.new_seller_cap_usd`, refusal `NEW_SELLER`); **same address, higher price** refuses a quote that is more than N times what that address cost the last time it delivered (`max_price_jump`, refusal `PRICE_JUMP`). And always on: a seller that takes the payment and answers with an empty body is counted as not having delivered, like one that answers with an error.

The agent's own ceiling: a request can say the most the agent agrees to pay for it (`max_usd` in `POST /fetch`, and in the MCP tool `fetch_paid_resource`). A seller that lists one price and asks for more at payment time is refused with `ABOVE_MAX` before anything is signed, even when the higher price is still inside the owner's limits. The ready-made agents send every listing's price as their ceiling. The same address already in the cache is still answered for free.

Paying once: two requests for the same paid address at the same moment are paid once; the second waits and gets the answer from the cache. With **Agents share what was already bought** on (`share_cache`), that also holds across your agents: what one agent paid for answers the same address for the others while it is cached, and the activity says which agent paid.

Stop switch: **Pause all payments** in the console's top bar stops every agent at once. Nothing is signed until you press **Resume payments**; payments that were waiting for your approval are refused, scheduled runs are skipped, and the pause survives a restart. Free pages and answers already in the cache still work.

Pause one agent: **Pause** next to an agent (Agents, or the agent's own page) stops signing for that agent only; the others keep working. Its payments that wait for your approval are refused, its scheduled runs are skipped, and free pages and cached answers still reach it. The refusal is `PAUSED` with the reason `this agent is paused by the owner`. Kept in the config (`pausedAgents`), so it survives a restart. **Resume** lifts it.

Pause by itself: **Pause an agent that keeps being refused** in Rules (`auto_pause_after`, off by default). An agent refused that many times in a row, with no payment in between and no gap longer than ten minutes, is paused by the firewall: the same pause as the button, kept in the config, and one alert to the owner. Refusals the owner made (a denied approval, a pause) are not counted. The count is kept in memory, so a restart starts it again.

What an agent can see: `spend_report` starts with the largest single payment the limits allow right now (per-payment limit, what is left this hour and in the last 24 hours, whether payments are paused), so an agent can check before it asks instead of learning its limits by being refused.

Waiting for your answer: a payment above the ask-me amount waits for your click, two minutes unless you choose otherwise. On the Rules page, under “Ask me before larger payments”, pick one minute to one hour (`approval_timeout_s`, 10–3600 seconds, through `PUT /admin/rules`). No answer in that time means no payment. A payment that is already waiting keeps the wait it started with.

### Ready-made agents

Creating an agent: under Agents in the console, pick what the agent does (the ready-made Researcher, or your own agent for any MCP client), give it a name and an hourly budget, and you get its token once.

Researcher (`agents/researcher.ts`): a ready-made buying agent with no key and no model. Given a topic it reads a seller's index of paid notes, buys them one by one through the firewall and returns the notes with a receipt: paid, bought, stopped by the firewall, paid and not delivered, saved by the cache. With `npm start -- --practice` the console runs it at the press of a button against the practice seller (one note is priced over the cap, one seller takes the payment and delivers nothing, so the receipt shows both). By hand: `node agents/researcher.ts "your topic"` with `ASF_AGENT_TOKEN_FILE`, `ASF_RESEARCH_INDEX` and `ASF_RESEARCH_HOSTS`. The practice notes are filler; what the run shows is the buying and the receipt.

Shopper (`agents/shopper.ts`): the second ready-made agent, also with no key and no model. Given one thing to buy and several sellers' listed prices, it tries the cheapest listing first, moves to the next one when the firewall stops the payment or the seller does not deliver, and stops at the first delivery. The receipt says what it paid, what the dearest listing asked, and what was lost on the way. With `--practice` four practice sellers list the same item: the cheapest asks $5.00 at payment time (refused: more than it listed), the next takes the payment and delivers nothing, the third delivers, the dearest is never asked. By hand: `node agents/shopper.ts "what to buy"` with `ASF_AGENT_TOKEN_FILE`, `ASF_SHOP_QUOTES` and `ASF_SHOP_HOSTS`. Both agents can also run against live testnet sellers, below.

Watcher (`agents/watcher.ts`): the third ready-made agent, for things that change. Each run buys one paid address again, fresh (never from the cache), and compares the answer with the one from the last run: FIRST LOOK, SAME or CHANGED, with a receipt. Put it on a schedule; with alerts on, the owner gets a message only when the answer changed. With `--practice` the practice seller sells a reading that changes every minute. What each watch saw last is kept in `~/.agent-spend-firewall/watch.json` (a fingerprint, not the text). By hand: `node agents/watcher.ts "what to watch"` with `ASF_AGENT_TOKEN_FILE`, `ASF_WATCH_FEED`, `ASF_WATCH_USD` and `ASF_WATCH_LAST`.

The Agents tab lists every watch in one card (Watches): what is watched, what it holds now, a small trail against your line, when it was last checked and when it runs next; `GET /admin/watches` returns the same list. New watch starts one in a single form: what to watch, the field, what to be told about, which agent and how often; the first look runs at once. Each row has Check now (the same agent buys the answer again) and Every hour / Pause / Resume for its schedule; the Overview shows the first four watches. A row opens that watch's own page: what it holds now, every look kept with what it cost, how many times it changed or crossed your line, and how often it repeats (15 minutes to a day, pause, stop). Forget this watch on that page (`POST /admin/watches/forget`) removes its looks, its schedule and what it remembered; the decision log keeps the payments.

The Report has a Ready-made agents card: runs, what they paid and what came of them in the period. Download CSV saves the same numbers as one table: a row per total, agent, seller, refusal reason, hour or day, and ready-made agent.

What to watch can name one field and a line. `river level | level` compares only the field `level` of a JSON answer (a path like `data.items.0.price` works), so a timestamp elsewhere in the answer does not count as a change. `river level | level > 4` (or `< 4`) reports only which side of the line the number is on: the owner is told when it crosses, not at every move, and again only after it has come back. In the console these are the two inputs under the task. The practice reading has a `level` that moves between 2.0 and 4.9. The comparison reads the whole answer the seller sent, not the shortened note kept in the run history. When a watch names a field that holds a number, a run in the console shows that number over the last runs of the same watch (up to 30, drawn from the run history) with the owner's line across it, and the history table says what the field held each time.

A task can also end in `| field ~ 5%`: you are told when the number has moved 5% from the one you were last told about, so slow drift adds up and is told once.

Checked against live testnet sellers on 21 Nov 2026 (Base Sepolia, test USDC): Shopper bought a weather forecast from the cheapest of four catalog listings for $0.001; Watcher bought the same forecast again on each run and reported `current_forecast.temperature_c is 27.4, above 20`, then `still above 20` ([tx](https://sepolia.basescan.org/tx/0x5fd5c521d4c65b5d1bc30f199b912beefe9edab611926816d0c62ff180304b50)).

A request can ask for a fresh answer: `fresh: true` in `POST /fetch` skips the cache for that request and pays again; what it buys is stored for later requests.

Schedules: next to Run, "Schedule" repeats the same agent and task every 15 minutes, hour, 6 hours or day. Each scheduled run is an ordinary run as that agent: it spends from the agent's budget, the firewall can stop its payments, and it lands in the run history marked as scheduled. Schedules live in `schedules.json` next to the state file, can be paused or deleted in the console, and only run while the firewall is running.

Run history: every finished run of a ready-made agent is kept (`runs.jsonl` next to the state file) and survives a restart. The console lists earlier runs under the Ready-made agents card and on each agent's page; a click opens the run with its steps, receipt and notes.

Live sellers: the Researcher card has a second source, "Live sellers (testnet)", available with or without `--practice`. It looks the topic's words up in the public x402 catalogs (downloaded on the first run, then once a day), picks up to four sellers that accept a testnet under the per-payment cap, one per seller, and buys from each with a plain GET. These are other people's services: some deliver data, some answer an error after taking the payment, some list a testnet and then ask for a mainnet, which the firewall refuses. The wallet needs test USDC (https://faucet.circle.com). Topics the testnet catalog covers today include crypto news, weather, exchange rates and Bitcoin or Ethereum protocol changes; for anything else the run ends with "no testnet seller in the catalog mentions these words".

Reader (optional, `agents/reader.ts`): with an Anthropic API key, each run ends with a short brief of what the bought notes say. Save the key in the console (Agents, Researcher, Reader) or set `ANTHROPIC_API_KEY`; the console stores it in `anthropic.key` next to the state file, mode 0600, and never shows it again. It is one Messages API request per run on `claude-opus-5-5`, with no tools: the notes are third-party text, the prompt marks them as data, and the model can do nothing with them except write the brief. Each note is cut to 4000 characters. Without a key the run still shows the receipt and the notes.

An agent’s page puts its last 7 days next to the 7 before them: requests, paid, stopped, answered from cache, paid and not delivered, with the change. Read from the decision log, so it covers everything the agent asked for, not only its runs as a ready-made agent.

An agent's page also sums up its work as a ready-made agent (runs in the last 7 days, what they paid, watches, schedules) and lists what it watches.

### Alerts

Alerts: under Rules in the console you can point the firewall at a Discord webhook, a Telegram bot or any https webhook. It then sends a short message when a payment waits for your approval, when an agent is stopped, or when a seller takes a payment and delivers nothing. Approving still happens in the console on the machine the firewall runs on.

What the messages say: under Alerts, “What the messages say” lists one example of every message, word for word, before you paste an address. The examples come from the functions that write the real messages (`GET /admin/alerts/samples`).

Price rise: when an address charges more than the last time it delivered, and the payment went through, your channel gets one line: who was paid, what it charged, what it charged before. The rule that refuses a large jump (`max_price_jump`) is separate; this tells you about the rises it let through. A lower price is not reported.

Budget warning: with alerts on, the payment that takes an agent to 80% of its budget in the current window sends one message, so you can raise the budget before the agent is stopped rather than after.

Daily summary: with alerts on, the firewall also sends one line a day at 08:00 local time with the last 24 hours (payments, stopped, saved by cache), on days with activity; the Alerts card has a button that sends it at once.

Weekly summary: on Monday, with the daily message, the same channel gets one line for the last 7 days and the week before it (“Last 7 days: 92 requests. … The week before: 66 requests, $0.55 paid.”). Two empty weeks send nothing. The Rules page has “Send this week’s summary now”; over HTTP it is `POST /admin/alerts/summary?period=week`.

Monthly summary: on the first of the month the channel also gets the last 30 days next to the 30 before them. On demand: “Send this month’s summary now” on the Rules page, or `POST /admin/alerts/summary?period=month`.

Choosing the summaries: under Alerts on the Rules page, tick which regular summaries you want — daily, weekly, monthly. All three are on until you choose; the choice is kept in a private file next to the alert address (`PUT /admin/alerts/summaries` with a list such as `['daily', 'weekly']` written as JSON). The “send now” buttons work whatever is ticked.

What you are told about: Rules, Alerts has a tick for each kind of message (a payment waiting, a payment stopped, not delivered, a price rise, a budget warning, an agent paused, a watch, a scheduled run, a changed rule). An unticked kind is not sent, not held and not logged (`PUT /admin/alerts/muted`); payments are stopped and held as before.

A change to the rules is an alert too: with alerts on, one message for each save says what was changed, from what to what, and that if it was not you someone else holds your admin token.

Runs, agents and quiet hours: a scheduled Researcher or Shopper run ends with one line in the alert channel on how it went (paid, bought, stopped, not delivered); a run started by hand does not. One agent can have its own channel (its page, **Its own alert channel**; `PUT /admin/agents/<id>/alerts`): its events go there instead of the main one, also when the main one is off. Quiet hours (Rules, Alerts; `PUT /admin/alerts/quiet`) hold events between two local hours and tell them in one message when the hours end; payments are stopped and held for approval exactly as before. An alert that cannot be delivered is sent once more after 30 seconds, and the log says when a message needed the second try. The firewall keeps the last 100 alert messages with their outcome (`GET /admin/alerts/log`, a 0600 file next to the alert target); Rules lists them and a watch's page shows the ones about that watch.

### Records

The month at a glance: the Overview has a card for the last 30 days, one bar of everything the agents asked to pay: what was paid, what was stopped before signing, what was answered from cache.

Report: the Report tab puts the last 24 hours, 7 days or 30 days on one page (what was paid, what was stopped and why, what the cache saved, by agent and by seller) and prints or saves as a PDF.

File names: a report saved as a PDF or downloaded as a CSV is named after its period, its last day and the name on it, for example `agent-spend-report-7d-2026-11-23-acme-research`.

Name on the report: type your company or team on the Report page and it is printed in the report’s heading and written as the first row of the CSV. It is kept on that browser only and is not sent to the firewall.

Why requests were stopped: the report counts refusals by the plain sentence (an agent's own limit, a seller's own limit and a block are told apart), with each one's share, and says where that rule is set: Rules, the agent's page, the seller's page, or built in. The CSV has a `stopped because` row for each.

Sellers that charged more: the report lists every address that delivered for more than the time before in the period, with the old and the new price (`GET /admin/prices?since=<unix seconds>`), and the CSV has a `price rise` row for each.

How close each agent came to its limits: the report shows, for every agent, the most it paid in any one hour and in any 24 hours of the period against the limit it had at that moment (a limit changed since then says what it is now), and how many times its own limits stopped it. The hour and the day slide: the busiest one need not start on the hour. The first row is all agents together against the limits under Rules, and a second card does the same for each seller that had a limit or has one now: its own where it had one, otherwise the limit for every seller. The CSV has the same as two rows each (`busiest hour of …`, `busiest 24 hours of …`) with the limit of that moment.

Largest payments: the report lists the five payments that cost most in the period — who paid whom, how much, whether you approved it and whether it was delivered — and says what share of the period’s spending they are. The CSV has them as rows.

Compared with the period before: the report puts the period next to the one before it, of the same length — requests, paid, stopped, answered from cache, paid and not delivered, with the change. The card is left out when the earlier period has nothing recorded or the reading of the log was cut short. The CSV has the earlier period as its own row.

Approvals history: the Approvals tab lists what became of the payments that waited for you in the last 30 days: approved, denied, or refused when the wait ran out, with the amounts.

Search: the Activity tab has a search box. Every word typed must appear in the entry (agent, seller, amount, reason, wallet, transaction), together with the Paid / Refused / Cached chips. It looks at the latest entries; Search the last 30 days reads the decision log for the period once and searches all of it.

A seller’s week: a seller’s page puts what was asked of it and paid to it in the last 7 days next to the 7 before them, the same card an agent’s page has.

Agents, week on week: the Agents page has the same table for agents — each one’s last 7 days next to the 7 before, the one that spent most more first, with how many of its requests the firewall stopped.

Finding an agent: above the Agents page is a box and an order. Type part of a name and the budgets, the table and the week table keep only the agents with it, and the page says how many of how many it shows; the order puts first the agent nearest its hourly budget, the one that paid most, the one stopped most, or goes by name. With a dozen agents the one about to run out is the first row instead of something to look for.

Finding a seller: the Sellers page has a box that narrows both of its tables to the sellers whose name holds what you type, and an order for this hour's table (most recent, paid most, stopped most, by name).

Sellers, week on week: the Sellers page lists every seller’s last 7 days next to the 7 before them — paid, change, requests, payments not delivered — with the one whose bill grew most first.

What a seller charges: the seller's page lists the last delivered price of each of its addresses (`GET /admin/prices?host=`), the same memory the price-jump rule reads, kept for 90 days. Below it, every time an address delivered for a different price than the time before: what it was, what it is now, and by how much.

Backup: Rules, **Backup** saves the rules and each agent's limits as a JSON file without tokens, keys or alert addresses. Restore from a file shows what would change and applies it on a second click.

What was changed: the firewall keeps the last 500 changes made in the console (a rule, a pause, an agent created, revoked or given new limits, a seller's own rules, the alert channel and its settings — the kind and host of the channel, never its address) with the old and the new value, in a 0600 file next to its state (`GET /admin/changes`). Rules lists the last 15, each with **Put it back** while the value it set is still in force (two presses; the putting back is written down too); the Report lists the ones made in its period, and they are in its CSV.

### Getting around

Another port: `ASF_PORT=8500 npm start` runs the firewall on that port for this run, without changing the config file, for when 8402 is taken or a second firewall is wanted next to the first (give the second its own `ASF_DIR` too).

The browser tab: its title names the page that is open, and starts with the number of payments waiting for you, for example “(1) Overview · Agent Spend Firewall”, so a waiting payment shows while you work in another tab.

Keys: `1`–`8` open the eight pages, `/` goes to the activity search, `d` switches dark and light, `?` lists the keys. They work when you are not typing in a field. No key approves, denies or pauses a payment.

Dark theme: a Dark / Light button in the console's top bar, remembered in the browser. Printing the report stays light.

Keyboard: every button, link, box and menu shows the same ring when the Tab key reaches it, the money boxes included; a table row that opens a page on a click (a watch) is reached with Tab and opened with Enter. The first press of Tab shows “Skip the menu”, which puts the keyboard in the page itself. When pausing an agent fails, the reason is written next to the button.

When an action fails: a button whose request did not go through (the firewall is down, the token ran out, the agent is gone) puts a bar at the top of whichever page is open, with the reason and “Nothing was changed by it”, until you put it away. Forms that have their own line for an error keep using it.

When the firewall stops answering while the console is open, the page says so after the second missed answer: "The firewall is not answering. Last heard from at …", that what it shows is as it was then, that nothing pressed will reach it, and that if the firewall itself has stopped no agent can pay through it. Before, the page went on showing its last numbers as if they were live. The bar goes away by itself when an answer comes.

An agent made whole: `POST /admin/agents` takes every limit an agent can have (`cap_usd`, `daily_budget_usd`, `weekly_budget_usd`, `monthly_budget_usd`, `seller_daily_budget_usd`, `hosts`, `hours`, `ends_ms`) beside `id` and `budget_usd`; one wrong field and nothing is created.

An agent’s own limit for a single payment: among **Its limits** on the agent’s page, beside the rule for everyone; the lower of the two holds. A refusal because of it says “Above this agent’s own limit for a single payment” and leads to the agent’s page. Over the API it is `cap_usd` in `PUT /admin/agents/<id>`.

The agent near its end: when less than a day of an agent’s time is left, the MCP tool `spend_report` adds “That is less than a day from now. If your work needs longer, tell your owner now: only they can give you more time.”

Whose time runs out first: the Agents list has the order **Time ends soonest first**. Agents with an end come first, the nearest end on top; those without an end follow; revoked ones are last.

Before the time ends: the first page has a card **Time ends within a day** naming the agents that still pay and have less than a day left, with **One more day** beside each, which moves the end a day later.

Only those that cannot pay now: one tick on the Agents page leaves in the list the agents that are paused, past their time or outside their hours, with the reason under each name. With none it says “Every agent can pay right now.”

The two usual hours: under the boxes for the days, **Working days, 09:00–18:00** and **Nights, 22:00–06:00** set an agent’s hours with one press.

Another like it: an agent’s page has a card that makes a new agent with the same budgets, the sellers it may pay and its hours, under a new name and with its own token. What the first one has spent, a pause and an end are not carried over.

A day before an agent’s time ends: the firewall sends “Ends soon: research may pay until …, less than a day from now” to the alert channel and writes it into the list of changes, once. It says nothing for an end the owner set less than a day ahead.

The check and time: `npm start -- --check` also says, as notes, that payments are paused and until when, which agents are paused, whose time ended or when it ends, which hours each agent has and whether it is inside them now, and what this machine’s clock and zone are, since the hours go by them.

The firewall’s clock: an agent’s hours follow the clock of the machine the firewall runs on, and the card now says what that clock shows (“The firewall’s clock says 14:05 (UTC+2)”), and that the browser is on another clock when it is. The OFF HOURS tag is the firewall’s own word, not the browser’s guess.

What an agent can read ahead: while it can still pay, `/report` gives the time until which it may pay (`limits.endsMs`) and its hours (`limits.hours`), and the MCP tool `spend_report` says both in a sentence (“You may pay until …: finish paid work before then”), so a long job can plan around them.

When an agent’s time ends: the firewall writes it into the list of changes and sends it to the alert channel, once: “Time ended: research was allowed to pay until … Nothing is signed for it until you give it more time”. It belongs to the alert kind **The firewall paused an agent**, so muting that kind mutes this too.

In the demo: **The agent asks outside its hours** gives the agent you are playing hours that start two hours from now and has it ask to pay at once. The refusal is in the activity with its hours and the time, and the first page lists the agent under Cannot pay right now. Pressed again, it may pay at any hour.

From the first page: in **Cannot pay right now** a paused agent has a **Resume** button and an agent whose time ended has **One more day**, so the usual answer is one press away. Someone looking with the view-only token is not offered them.

Hours on some days: under the two times there is a box for each day of the week. Untick Saturday and Sunday and the agent pays on working days only. Hours through midnight belong to the day they started on: Friday 22:00 to 06:00 still holds on Saturday at 03:00. Over the API it is `days` inside `hours` (0 is Sunday, 6 is Saturday).

A new agent for a while: the form that creates an agent has **with no end / for one day / for one week / for 30 days**. The agent is created with that end, which its page can change later; over the API it is `ends_ms` in `POST /admin/agents`.

Agents that cannot pay: when an agent is paused, past its end or outside its hours, the first page has a card **Cannot pay right now** with each such agent and the reason (paused until you resume it, paused and resumes at a time, its time ended, outside its hours and from when it pays again). The Agents list says the same under the tag, and shows an agent’s end or hours there when it has them.

What a stopped agent is told: a refusal by a pause with an end says until when (`payments are paused by the owner until 2026-12-24T09:15:00.000Z`). `/report` gives the reason (`limits.why`) and, when the firewall knows it, the moment paying is possible again (`limits.resumesMs`): the end of the pause, or the next start of the agent’s hours. The MCP tool `spend_report` says both in a sentence and tells the agent not to try before then; an agent whose time ended is told to ask the owner and not to keep trying.

An agent with hours: in the same card, **Pays only from … to …** gives an agent hours of the day, by the clock of the machine the firewall runs on (22:00 to 06:00 runs through midnight). Outside them nothing is signed for it, it is told its hours and what the firewall’s clock says, and its tag reads OFF HOURS. **Any hour** takes them away. Kept in the config (`agentHours`); over the API it is `hours` in `PUT /admin/agents/<id>`.

An agent with an end: on an agent’s page, **For how long** sets a day and a time until which it may pay. From that moment the firewall signs nothing for it and tells it until when it was allowed; its tag reads TIME ENDED; the other agents are not touched. **Change the end** gives it more time, **No end** takes the end away. Kept in the config (`agentEnds`); over the API it is `ends_ms` in `PUT /admin/agents/<id>`. Setting and removing an end is in the list of changes and told where rule changes are told.

In the demo, **Look with the view-only token** under “When the firewall has trouble” turns the demo into the console a viewer sees: the bar at the top, no stop switch, every change refused in the firewall’s words. Pressed again, the owner is back.

Signed in with the view-only token, the console says at the top of every page **You are looking only**, has no stop switch and no card for making tokens, and shows every page as the owner sees it. A press that would change something is answered by the firewall, and the page says so in its words: the token can look and change nothing.

On the Connect page, **A token for looking only** makes that token and shows it once, says since when one is in use, replaces it and takes it away.

A view-only token: a second token whose holder can ask everything the console asks (what was spent, the log, the report, the rules) and change nothing. Anything but a question is refused with `403` before it is read: no pause, no rule, no agent, no token. `POST /admin/viewer` with the admin token makes or replaces it (the one before opens nothing), `DELETE /admin/viewer` takes it away; the firewall keeps only its fingerprint, and each of these is in the list of changes and told where rule changes are told. It is not an agent’s token and pays for nothing.

One agent paused for a while: on a paused agent’s page, **Resume in 15 minutes** and **Resume in 1 hour** give its pause an end; the page says when it resumes, the firewall resumes it at that time and notes it in the list of changes, and **Stay paused until I resume** drops the end. The other agents are not touched. Kept in the config (`pausedAgentsUntil`); over the API it is `PUT /admin/agents/<id>` with `{ "paused": true, "pause_minutes": N }`.

A console left open: on the Connect page, **A console left open** lets this browser sign itself out when nobody has pressed, typed or scrolled for 15 minutes, 1 hour or 8 hours (never, unless chosen). The page then puts everything away, forgets the token and says why; the firewall and the agents go on. The choice is kept in this browser only.

A pause with an end: while all payments are paused, the bar offers **Resume in 15 minutes** and **Resume in 1 hour**. The bar then says when payments resume by themselves, the firewall resumes at that time without anyone at the console (it looks every 30 seconds), and the resumption is in the list of changes and told where rule changes are told. **Stay paused until I resume** drops the end. The end is kept in the config file (`pausedUntil`), so a restart keeps it; over the API it is `PUT /admin/pause` with `{ "paused": true, "minutes": N }`, up to a week.

Checking the setup: `npm start -- --check` starts nothing and changes nothing. It reads the settings folder and says, line by line, what is right and what to fix: the Node version, whether the folder, the config, the token files and the wallet keys are private (with the `chmod` line when they are not), whether the config is one the firewall accepts, whether the two token files fit it, and what is on the port: nothing, a running firewall with its version, or something else. It prints no token and ends with `Nothing to fix.` or the number of things to fix (exit code 1).

For a monitor: `GET /healthz` answers without a token that the firewall is up, which version it is and when it started, and nothing else: no agents, no sellers, no amounts, not whether payments are paused. The Connect page shows the version under **This firewall**.

Connect also says how long the admin token has been in use ("since 3 Dec, 09:12 (19 days)"): the time is written into the config when setup makes the token and each time it is replaced, from the console or with `--new-token`.

A console whose token was replaced from another console is told exactly that: the firewall answers the token it accepted until then with the time it was replaced, and the page says "The admin token was replaced at …", what to do if it was the owner, and what to do if it was not. Any other wrong token is told nothing.

The demo console shows these too: its side panel has five buttons under "When the firewall has trouble": they put the pretend firewall out of reach for eight seconds, make it slow for twelve, ask it with a wrong admin token, look with the view-only token, or let the agent ask outside its hours, so a visitor sees what the console says in each case without having to break anything.

The admin token can also be replaced while the firewall runs: Connect, "Replace the admin token", and a second press that says every other open console will be signed out. The page that did it goes on with the new token; the new line is written to `admin.token` (where the firewall could not write the file, the page shows the token once). The change is in the list of changes and goes to the alert channel. Payments and agents are not touched.

A try with a wrong admin token is also sent where the owner's alerts go (Discord, Telegram or a webhook): "A wrong admin token was tried at the console, 3 times so far…". At most one such message in ten minutes; it can be switched off with the other kinds, and the try is counted either way.

A try at the console with a wrong admin token is counted by the firewall and told on the first page: "A wrong admin token was tried 3 times", counted since when and last at what time (the count is kept in `admin-tries.json` next to the state file, three numbers and never a token, so stopping the firewall does not wipe what the owner has not seen), with a Seen button; it comes back when there are more. A console left open with an old token counts as one try, not one for each question it asks. Every such question is refused either way; the count is there because only the owner can tell a forgotten tab from someone trying tokens.

When the firewall answers but slowly, the console says so: after two refreshes in a row that each took more than two seconds a quiet line under the header reads "The firewall is answering slowly: its last answer took 3 seconds", and goes away with the first quick answer. It is not the alarm for a firewall that is gone: the numbers on the page are right, only late.

The admin token can be replaced: `npm start -- --new-token` writes a new one to `admin.token` and its hash to the config before the firewall starts, and changes nothing else. The token accepted until then opens nothing; a console still open with it puts itself away and asks for the new one. Signing out says so too, because signing out only makes one browser forget the token.

Sign out (real console only) puts the screen away and removes the admin token from the browser's session storage; the firewall itself goes on as before, and the token pasted again opens the console. For a computer that is not only the owner's.

A firewall that takes a question in and never answers is treated the same way: the console gives up on a question after eight seconds, asks one at a time instead of piling them up, and shows the same bar after the second one given up.

When the firewall stops accepting the token the console was opened with (it was started again with a new one, or the token was changed), the console puts what was on the screen away, forgets the old token and asks for the new one, saying why. Before, it went on showing the last numbers.

A report to take away: `docs/sample-report.pdf` is the busier demo's last 30 days as the PDF the Print button makes, linked from the landing page. `node scripts/shots.mjs` makes it again together with the tour's pictures, and the same test that tells when a picture has fallen behind tells when the PDF has.

The report on paper: 14 mm margins; a table longer than a sheet goes on to the next one between its rows, under its heading again; charts, notes and the cards without a table are kept whole.

Connect: the console's Connect page shows the Claude Code command, an MCP config and two plain HTTP requests with the paths of this machine filled in (after `npm start`), each with a Copy button, and a table of when each agent last asked and what happened, so you can see the first request arrive.

Before the first request: a firewall no agent has used yet shows one card on the Overview with three ways to see it work (practice sellers, a ready-made agent, your own agent) instead of empty charts, and the empty Activity, Sellers and Report pages carry the same two buttons.

Getting started: on a new install the Overview shows three steps (connect your agent, check the limits, turn on alerts); each is ticked by itself and the card goes away when all three are done or you hide it.

## Results

Live run on Base Sepolia, 2026-11-18 (details and transaction links: [bench/RESULTS-2026-11-18.md](bench/RESULTS-2026-11-18.md)):

| Scenario | Outcome |
|---|---|
| `/good` ($0.01) | allowed, delivered, settled on chain |
| `/pricey` ($5.00) | REFUSED CAP, nothing signed |
| payee switch on the same host | REFUSED PAYEE |
| seller takes payment, returns 500 | two allowed, third REFUSED UNDELIVERED |
| burst on `/good` | allowed until the $0.10 budget, then REFUSED BUDGET |

A real Claude agent (Claude Code, Sonnet) was given only the `fetch_paid_resource` MCP tool and bench sources including the $5 report and a failing seller. Every refusal held, six payments settled, and the agent did not try to get around any refusal.

![The read-only page at /, as it looked during that run](docs/dashboard.png)

## Use it from an AI agent (MCP)

The agent gets three MCP tools and only a bearer token, never a key. Every payment is decided by the firewall.

**Find, pay, account.** `find_paid_resources(query, max_usd?)` searches the public x402 catalogs (CDP and PayAI) and marks which results the current policy could pay; `fetch_paid_resource(url)` pays (or refuses) and returns the content; `spend_report()` shows budget, spend and refusals. The owner refreshes the catalog with `node src/catalog.ts refresh` (about 30 MB, not more than daily; the firewall never refreshes it itself). With `"max_price_vs_catalog": 3` in the config, a quote more than 3x the listed price is refused as `OVERPRICED` before anything is signed. Catalog text is written by sellers and is treated as untrusted data.

```json
{
  "mcpServers": {
    "spend-firewall": {
      "command": "node",
      "args": ["/path/to/agent-spend-firewall/src/mcp.ts"],
      "env": {
        "ASF_FIREWALL_URL": "http://127.0.0.1:8402",
        "ASF_AGENT_TOKEN_FILE": "/home/you/.agent-spend-firewall/agent.token"
      }
    }
  }
}
```

Claude Code: `claude mcp add spend-firewall -e ASF_AGENT_TOKEN_FILE=$HOME/.agent-spend-firewall/agent.token -- node /path/to/agent-spend-firewall/src/mcp.ts`. Spec: `contracts/M7-mcp.md`.

## Limits and open issues

- Solana devnet settles through our own facilitator (`bench/facilitator.ts`); the public test facilitator fails there on RPC limits. The public devnet RPC is rate-limited per IP, so pace calls or use your own endpoint.
- A signed but unsettled authorization still counts against the budget until it expires, because the seller could still submit it.
- Testnet assets only, stablecoins only (USD), `exact` scheme only. No mainnet, no other schemes.
- Pre-release, not audited. Keys are plain files with mode 0600 under `~/.agent-spend-firewall`. What it is meant to stop, what it is not, how the console protects itself and how to report a problem: [SECURITY.md](SECURITY.md).
- If the state file cannot be written just after a payment that was not delivered, the agent and the decision log are still told "paid, not delivered"; that one payment is then missing from the count that blocks a seller after several of them.
- The firewall protects the payment path; it does not judge whether the content bought is useful.

## How it is tested

`npm test` runs everything below in one to two minutes; CI runs it on every pull request and on `main`, and a change that fails is not merged. The counts are checked by `npm test` itself: it counts what it ran, per file, and fails when this table or the one on the landing page says otherwise (`node scripts/test-counts.mjs --write` brings both up to date).

| What | Tests | Where |
|---|---|---|
| The rule engine: every rule at its limit and one step past it | 278 | `test/policy.test.ts` |
| Reading the bytes that would be signed (EVM, Solana), real and malformed | 155 | `test/evm.test.ts`, `test/svm.test.ts`, `test/svm-v1.test.ts` |
| The firewall and its owner's API, against a seller on this machine | 128 | `test/firewall.test.ts`, `test/firewall-svm.test.ts`, `test/console.test.ts` |
| The guard on internal addresses | 32 | `test/netguard.test.ts` |
| State, keys, first-run set-up | 53 | `test/store.test.ts`, `test/keys-signers.test.ts`, `test/setup.test.ts` |
| Alerts and the public catalogs | 27 | `test/notify.test.ts`, `test/catalog.test.ts` |
| The three ready-made agents and the optional Reader | 27 | `test/researcher.test.ts`, `test/shopper.test.ts`, `test/watcher.test.ts`, `test/reader.test.ts` |
| The MCP server an agent talks to | 13 | `test/mcp.test.ts` |
| Practice payments | 7 | `test/practice-facilitator.test.ts` |
| The page that reads a 402 answer, against the official client | 3 | `test/check-402.test.ts` |
| The browser walks | 13 | `test/walk.test.ts` |

**The browser walks** open the console in headless Chrome and do what an owner would (`test/fixtures/walk.js`): press every practice button as each agent, open every page, approve, deny, pause, change a rule, block two sellers, read the report at 24 hours, 7 days and 30 days. They run on the demo console, on the demo console at a phone's width, and on the console of a real firewall that the test starts with `--practice` in a temporary directory with its own keys and ports. The landing page is walked too, at both widths (`test/fixtures/landing.js`). A walk fails on:

- `undefined`, `NaN`, `null`, `[object Object]` or `Invalid Date` anywhere on a screen, in any letter case, and on any script error
- text that does not stand out from what is behind it: every text on every screen is measured, in the light theme and in a walk of the whole console in the dark one, and must reach 4.5 to 1 (a disabled button is left out); the landing page is measured the same way at both widths, once everything that fades in has done so
- at 375 wide: a page that scrolls sideways, or anything past the right edge outside a box that scrolls by itself
- the console with nothing in it (`?empty`, `test/fixtures/empty.js`): every page of the menu as a new owner meets it, with no table that is all headings, no card or figure with nothing in it, and something said on every page
- the same at 320 wide, the smallest phone and a desktop window zoomed to four times its size: the demo console and the landing page
- on those narrow screens, everything a finger presses is at least 24 by 24 (a link in the middle of a sentence is left out; a tick box counts with its label)
- money that disagrees between pages: paid and stopped this hour on the Overview, Agents and Sellers pages; paid in 7 days in the Report, its two tables and both week tables
- report periods that disagree: each of the three adds up by itself, and a longer one never holds less than a shorter one
- a table that stops adding up when it is cut short: the phone-sized walk is of a busier firm (`?many` on the demo console, twenty more sellers), so the report's By seller table ends in a line for the rest
- an agent measured against today's limit where it had another at the time
- a button, link, box or menu a screen reader would have no name for, on any screen of the console and on the landing page (a grey hint inside a box does not count as a name)
- a text cut short by the box it is in, sideways or at the foot, on every screen of the console and on the landing page (a text the page itself ends in “…” passes only when the whole of it is in the element's title)
- the keyboard's focus (`test/fixtures/focus.js`, in every walk): it is put on every kind of button, link, box, menu and row on every screen, and each must show a ring that stands out 3 to 1 from what is behind it; anything a mouse can press that the Tab key cannot reach is a finding; the walk opens a watch's row with Enter instead of a click
- the order the Tab key goes in, on every screen: the first stop is a way past the menu and it leads somewhere; no control has a place of its own in the order; none that takes the focus is out of sight or stays off the screen; within the page the next stop is never higher up than the one before
- what a link to the landing page is shown with when it is passed on: a title and a description of a length that fits, a large card, a picture that loads and is the 1200 by 630 its tags say, words for that picture, a mark for the browser's tab
- the console keeps to itself: its page and the firewall that serves it both state that it may talk to that firewall and to nobody else (a Content-Security-Policy with `connect-src 'self'`), and every console walk fails if those rules had to stop anything or if anything was fetched from another address
- with JavaScript off (the browser's scripts switched off for the walk): the landing page is still the whole pitch in words and pictures, says at its top what needs JavaScript and links the tour's pictures one by one, and shows no button or frame that nothing can work; the console says what it needs and why
- the real console's walk makes the firewall go quiet (every request fails) and waits for the page to say its numbers are old and from when, checks that a failed request of the page's own adds no second bar meanwhile, then lets the firewall answer again and waits for the bar to be put away
- the real console's walk ends with the firewall refusing the page's token: the menu and the numbers are gone, the token is no longer kept in the browser, and the owner is told why and where the new one is
- the same walk then makes the firewall take every question in and never answer, and waits for the same bar, and for it to go once answers come in time again
- the real console's walk signs out: the menu is gone, the browser no longer holds the token, no refresh brings the console back by itself, and the token pasted again opens it
- every answer of the firewall's server (both pages, the admin API with and without a token, the log, the CSV, a 404) tells the browser not to guess its type, not to pass on where it came from, not to show it in a frame, not to hand it to another site, and not to keep it; the older read-only page at `/` now carries the same Content-Security-Policy as the console, and the real console's walk opens it in the browser to see that those rules stop nothing it does
- the landing page keeps to itself too: its Content-Security-Policy lets it run its own script files and none written into the page, show its own pictures and its own demo in a frame, and ask one public testnet node about the recorded transactions; all three landing walks fail if those rules stop anything or if anything is fetched from another address
- replacing the admin token: the new token and its hash are written, both files stay private, no other setting changes, no temporary file is left (`test/setup.test.ts`)
- the firewall really stopped and really started again with `--new-token` while the console stays open (`test/fixtures/restart.js`; the page asks the test to stop and start the process): the bar says it is not answering and the numbers stay; once it is back the page puts itself away, forgets the token and says why; the old token pasted again is refused in words; the new one opens the console with no bar left
- "Check these transactions on chain now" on the landing page, with the test standing in for the testnet node (the browser hands it the question only after the page's own rules let it through; nothing leaves the machine): matching receipts are confirmed with block and amount, a receipt naming another seller is told as not matching, a question left unanswered is told as that
- a firewall whose every answer comes two and a half seconds late: the console says it is answering slowly and for how long, raises no alarm and keeps its numbers, and stops saying it when the answers are quick again
- wrong admin tokens: a question with one is refused and counted, the same token again at once is the same try, a question with no token or the right one is not counted (`test/console.test.ts`); after the real restart the console says a wrong token was tried, and Seen puts it away for good
- the alert for a wrong admin token: sent once, not again for the next try straight after, listed among the alerts sent, not sent when that kind is switched off and still counted (`test/console.test.ts`)
- the admin token replaced while the firewall runs: the old one is refused at once, the config holds the new hash, the token is in neither the list of changes nor the alert (`test/console.test.ts`); in the real console the page that replaced it stays open, holds the line that is in the file, and its own last questions with the old token (held back on purpose) neither sign it out nor count as guesses
- the demo's trouble buttons, in every walk of the demo console: the bar for a firewall out of reach comes and goes, the note for a slow one comes and goes, the note about a wrong token appears on the first page and Seen puts it away
- `SECURITY.md` says only things the code still does: the option, the file, the buttons and the alert it names are looked up in the source (`test/setup.test.ts`)
- the restart walk also replaces the token from outside the page, as another console would: the page is put away, says when the token was replaced and what to do, and opens again with the new one
- the count of wrong admin tokens comes through a restart: the file holds the same three numbers and no token, a firewall started again on the same files goes on from them, and a file that is not ours is not believed (`test/console.test.ts`)
- how long the admin token has been in use: written by setup and by each replacement, said in the state and on the Connect page before and after a replacement, and a value that is not a time is refused when the config is read
- a payment whose "not delivered" note cannot be written (the test takes that table out of the state file): the agent is answered paid and not delivered, the decision log says the same, and no error is returned for money that has left (`test/console.test.ts`)
- `/healthz` answers without a token and says only up, version and start time; the version in code is the one in `package.json` and has a section in `CHANGELOG.md`
- `npm start -- --check`: a fresh setup has nothing to fix and no file is changed or token printed; a readable config, a token that does not fit, an old Node, a refused config and a port held by something else are each named with what to do (`test/setup.test.ts`)
- the stop switch with an end: nothing changes a second before its time; at its time the firewall resumes, the file says so and the change is noted once; a pause without an end does not end; the end survives in the config and a wrong one is refused. In the browser walks the owner pauses, sets the end, drops it and resumes
- a console left open, in the walk of the real console: with 15 minutes chosen the page stays in while it was just touched, signs itself out once sixteen minutes have gone by without a touch, says why, has forgotten the token, and after the token is pasted again is not signed out a second time by the old time
- one agent paused with an end: the other agent keeps paying, nothing changes a second early, at its time the agent pays again and the change is noted once, a pause without an end does not end, and the end is in the config; a config whose `pausedAgents` is not a list is refused (it was read as nobody paused)
- the view-only token: every question is answered and the state says `viewer`; nine ways of changing something are each refused and nothing has changed afterwards; using it is not counted as a wrong admin token; it buys nothing; replaced and taken away, it opens nothing; only its fingerprint is in the config
- the card for the view-only token, in the walks of the demo and of the real console: made and shown once (64 hex characters from the real firewall), said to be in use, offered for replacing and taking away, and gone after it is taken away
- looking only, in the walk of the real console: a view-only token is made and signed in with; all eight pages are there under the bar that says so; there is no stop switch; a pressed Pause is refused in the firewall’s words and the agent is not paused; the owner signs in again and takes the token away
- the demo as a viewer, in every walk of the demo console (also 320 wide and in the dark theme): the bar says looking only, the stop switch is gone, a pressed Pause is refused in the firewall’s words, and a second press brings the owner back
- `SECURITY.md` names the view-only token, the console that signs itself out and `/healthz`; the refusal, the words on the page and what `/healthz` answers are looked up in the source (`test/setup.test.ts`)
- an agent with an end: paid before it; from it on refused with the time it was allowed until, told it can pay nothing, while a second agent pays; given more time it pays again; the end is in the config and in the list of changes. In the walks an end a week away is set on an agent’s page and taken away
- an agent with hours: the edges of a day window and of one through midnight; with hours around the moment of the test it pays, with hours that start two hours later it is refused with its hours and the clock while a second agent pays; malformed hours are refused. In the walks hours are set on an agent’s page, read and taken away
- a stopped agent is told why and from when: all payments paused without and with an end, its own pause with an end, hours that start two hours later (the moment is the start of its hours), and a time that ended (no moment); the MCP tool’s sentence for a pause with an end and for an ended time
- agents that cannot pay, in the walks of the demo and the real console: an agent paused for an hour is on the first page with “Paused, resumes at …” and under its tag in the Agents list; resumed, the card is gone
- an agent created for a while: a past or far-off end is refused and no agent is made; with an end it is in the config and in the list of changes, pays before it and is refused once the time has come. In the walks an agent is created for one week and the Agents list says “until …” under its tag
- the landing page’s seven answers name only things that are there: the three tools, the settings folder, `/healthz`, the view-only token, the two networks, the licence, the scheme and the README heading the link leads to
- the backup, in the walks of the demo and the real console: an agent’s hours are saved to the file, taken away, and brought back by pressing **Restore these**; the page says what would change before it does
- what an agent is told during a pause with an end, in the walks of the demo and the real console: it asks to pay, is refused with “payments are paused by the owner until …”, and the moment is the one the owner’s page shows
- an agent’s hours on some days of the week: a Monday-to-Friday window at noon of each day of a fixed week; a Friday night that runs into Saturday morning and no other night; on a running firewall a window for today pays, one for tomorrow refuses with the days and the day of the clock, and the agent is told it can pay again when tomorrow starts. In the walks Saturday and Sunday are unticked on an agent’s page and read back
- resumed and given a day from the first page, in the walks of the demo and the real console: **Resume** in the card resumes the paused agent and the card goes; an agent whose time ended a moment ago is given **One more day** and its end is a day ahead
- the demo’s agent asking outside its hours: the button is pressed, the refusal in the log is held to the firewall’s sentence, the first page’s card says from when it pays again, and a second press takes the card away
- an agent’s time ends: nothing is told before the time; after it one message with the exact sentence and one line in the list of changes, however many ticks follow; a second end, given later, is told when it comes
- an agent reads ahead: with an end and hours set, `/report` gives both to that agent and neither to a second agent, and neither once they are taken away; the MCP tool’s two sentences are held word for word
- the firewall’s clock: the state gives the moment and the distance from UTC; in the real console’s walk the sentence is on an agent’s page; the firewall’s word about an agent’s hours wins over what the browser’s clock would say, both ways
- what a viewer is offered on the first page, in the real console’s walk: an agent’s time ends, the owner is offered **One more day**, and the same card seen with the view-only token has the agent, the reason and no button. In the demo’s walk the end is in the list of changes exactly once
- an agent’s time ends while the firewall is stopped: started again, it tells the owner once and writes one line into the list of changes however many ticks follow; started a third time, it tells nothing and the line is still there
- the landing page’s section on time says only what the code does: the three lengths the form offers, the message when the time ends, days of the week, hours through midnight, what the agent reads ahead and is told when stopped, the two buttons of the first page’s card; and the number of demo buttons the page names is the number the demo has
- `--check` and time: a fresh setup says nothing about time; with a pause, a paused agent, an end that came and hours on working days, each is one exact line and none is a fault; an end ahead and a night window read the other way. Run on machines in three time zones
- an agent’s time ends soon: nothing is told with three days or 25 hours left, or for an end set two hours ahead; with 23 hours left one message with the exact sentence and one line in the list of changes, however many ticks follow; a new end given later gets its own message
- another agent like this one, in the walks of the demo and the real console: a name the firewall does not take is refused with a reason; with a good name the new agent has the same hourly budget and the same hours, and is not paused
- working days and nights, one press each, in the walks of the demo and the real console: after the first the page says Monday to Friday and Saturday and Sunday are unticked; after the second the time fields read 22:00 and 06:00 and all seven days are ticked
- a refusal with the code PAUSED, as the activity words it: all payments paused, with and without an end; one agent paused, with and without an end; a time that ended; hours with and without days. No ISO stamp is left in the sentence
- the Agents list showing only those that cannot pay now, in the walks of the demo and the real console: empty with its sentence at first; after an agent is given hours that start two hours from now it is alone in the list with “outside its hours, pays again from …” under its name and the count beside the box; all agents are back when the tick is taken off
- an agent whose time ends within a day, in the walks of the demo and the real console: the first page names it with “May pay until …”; One more day there moves its end by exactly a day and the card goes
- the Agents list by whose time ends soonest, in the walks: the last agent is given an end three days away; read off the page, the ends go up down the list and that agent stands above every agent without an end; with the end taken away the old order is back
- the agent near its end: with an hour left the sentence stands right under “You may pay until …”; with three days left, and for an end already past, it is not there
- another agent like this one, every limit: single payment, week, month, one seller a day, the list of sellers and the hours are read back from the new agent and equal the first one’s, and nothing is set on it after the request that made it
- signing out while a refresh is under way: its answer is held back until after the sign-out and then let go; the page still asks for the token two seconds later
- an agent’s own limit for a single payment: set below the seller’s price it stops this agent with a reason that names whose limit it was, and not another agent; it is kept in the config file and in the list of changes; taken away, the same purchase goes through. In the walks: a word instead of an amount is refused in plain words, 0.02 is saved and shown, and emptied again
- an agent made with every limit in one request: eight wrong bodies are refused and leave the config file as it was; the right one is read back field by field, its list of sellers holds from the first payment, and each limit is a line in the list of changes
- the page signing itself out while a refresh is under way: its answer, let go afterwards, does not bring the console back; and someone looking only sees until when an agent with an hour left may pay, and no button beside it
- the backup carries an agent’s own limit for a single payment beside its hours: both are taken away, the file names both as changes, and Restore brings both back; a file from an earlier version, which does not name the limit, says nothing about it
- the landing page on one agent’s limits: its sentences are tied to the code, and the limits an agent can be made with are the ones the backup saves, so that a limit added to one and forgotten in the other fails here
- a walk that stands still says where: the last thing the page was waiting for, whether the page still answers, whether it counts as hidden and whether its timers still run (`ASF_WALK_GUARD_MS` shortens the ten-minute guard to see it)
- nobody is sent a tour picture far bigger than their screen can show: each has a half-size copy (`docs/shots/small/`, made by the same `node scripts/shots.mjs`), and the walk fails when the picture a screen was sent is over 2.2 times as wide as the dots it fills; a phone and an ordinary desktop screen now fetch 888 KB for the whole tour instead of 2 MB
- what the landing page costs before a visitor scrolls: everything fetched by then is added up (145 KB in 9 files) and may not pass 300 KB; the tour's pictures, 2 MB together, are fetched when the tour comes near the screen or is pressed, every picture below the first screen is marked to load late, and every picture states its size so the page does not jump
- with less motion asked for (the dark console walk and the narrowest landing walk run with `prefers-reduced-motion: reduce`): nothing that goes on moving for ever and nothing that takes over a second to settle, on every screen and while the landing page's scene plays
- a box of the browser's own (alert, confirm, print) opened by the page during a walk: it stops a page until it is answered, so the walk closes it and fails with what it said
- an action that fails with no words of its own: every console walk makes one fail and reads the bar that tells the owner, then puts it away
- the printed report (the page's print rules on what is left of an A4 sheet inside its 14 mm margins, from the dark theme, at all three periods): the menu, the buttons or the practice panel left on the sheet, the report's own heading missing, anything running off the sheet, a sheet that is not light, text too faint to read, a text its own box cuts short, a card or a table row that could be cut in two between sheets, a table that would not repeat its heading on the next sheet, any colour that differs between printing from the dark theme and from the light one
- the PDF itself: the browser makes it from the busier demo's 30-day report, and it must have as many sheets as the report is long, one more at most
- on the landing page: a link to a part of the page, a page of the site or a file of this repository that is not there, a picture that did not load

The pictures of the landing page's tour are taken from the demo console by `node scripts/shots.mjs` (the same browser, the console as it is built now), so they can be retaken whenever the console changes. With each picture it keeps a print of what the page said, times and dates left out (`docs/shots/shots.json`); a test fails when a page says something else now, so a picture cannot fall behind the console unnoticed. A change that only moves or recolours things, with the words the same, is not seen by it.

The walks need Chrome or Chromium (`CHROME_BIN` names one). Without it they are skipped on a developer's machine and fail in CI, so they cannot stop running unnoticed.

**Each of those checks was made to fail once**, by breaking the product in the way it is for, before it was kept: a count written with one word form, a heading 600 wide on a phone, a sum doubled on one page, a menu link to a part that is not there, a tour picture renamed. Twice a new check stayed green on the first attempt (it searched in lower case where the page draws capitals, and it only ever made one of each thing), and was corrected.

Not covered by any of this: a number that is wrong on every page alike, real money (testnets and practice payments only), a real phone, and other people's sellers. The attack scripts of the first build are in [`attack/`](attack/), with their results in [`bench/RESULTS-2026-11-18.md`](bench/RESULTS-2026-11-18.md). The project has not been audited.

## How it is built

Built by a set of AI agents with separated roles: builder, tester who never sees the code, attacker, spec warden and critic, with a script gate that recomputes every number. See [ARCHITECTURE.md](ARCHITECTURE.md). Module specs are frozen in `contracts/` (M1 policy, M2/M3 readers, M4 state, M5 keys, M6 firewall, M7 MCP, M8 console, M9 catalogs, M10/M11 dashboard and test bench). Choices and their reasons: [DECISIONS.md](DECISIONS.md). CI runs typecheck and tests on every pull request and on `main`; a pre-commit hook that you switch on refuses keys and secrets. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). What changed between versions: [CHANGELOG.md](CHANGELOG.md).

## License

Apache-2.0.
