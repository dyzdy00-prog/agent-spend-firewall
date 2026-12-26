// "Work out your agent's allowance": turns four answers into a working firewall config
// and runs two runaway loops through the real policy engine (window.ASFPolicy) to show what it stops.
(function () {
  "use strict";
  var P = window.ASFPolicy, $ = function (id) { return document.getElementById(id); };
  if (!P || !$("gWhat")) return;
  var NET = "eip155:84532", USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
  var money = function (n) { return "$" + (n >= 100 ? Math.round(n).toLocaleString("en-US") : (n < 0.1 ? n.toFixed(6).replace(/0{1,4}$/, "") : n.toFixed(2))); };
  var dec = function (n) { return (Math.round(n * 1e6) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, ""); };
  // An answer outside its range is said, not quietly replaced; until it is mended the numbers stay as they were.
  var ASK = { gPrice: [0.001, 10000, 0.01, "The price per call"], gCalls: [1, 100000, 60, "The number of calls"], gLose: [0.01, 100000, 5, "The most you can afford to lose"] }, good = {};
  function num(id) {
    var a = ASK[id], v = $(id).value.trim() === "" ? NaN : Number($(id).value), ok = v >= a[0] && v <= a[1];
    $(id).setAttribute("aria-invalid", ok ? "false" : "true");
    if (ok) good[id] = v;
    return ok ? null : a[3] + " is a number from " + a[0] + " to " + a[1].toLocaleString("en-US") + ".";
  }
  function wrong() { return ["gPrice", "gCalls", "gLose"].map(num).filter(Boolean)[0] || null; }

  function build() {
    var price = good.gPrice || ASK.gPrice[2], calls = good.gCalls || ASK.gCalls[2], lose = good.gLose || ASK.gLose[2];
    var normal = price * calls;
    // Neither the cap nor the budget is ever above what you said you can lose; both are whole cents, rounded down to it.
    var most = Math.floor(lose * 100 + 1e-6) / 100;
    var cap = Math.min(most, Math.max(0.01, Math.ceil(price * 3 * 100 - 1e-6) / 100));
    var want = Math.max(normal * 1.5, cap * 2), budget = Math.min(most, Math.max(cap, Math.round(want * 100) / 100));
    var policy = {
      networks: [NET, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"], cap_usd: dec(cap), budget_usd: dec(budget), window_s: 3600, max_validity_s: 600,
      min_amount_usd: "0.001", max_signatures_per_window: Math.ceil(calls * 2) + 10, known_hosts_only: false, payees: {},
      block_after_undelivered: 2, undelivered_window_s: 3600, agents: { "my-agent": { budget_usd: dec(budget) } }
    };
    var config = {
      listen: { host: "127.0.0.1", port: 8402 }, keyDir: "~/.agent-spend-firewall/keys", storePath: "~/.agent-spend-firewall/state.db",
      logPath: "~/.agent-spend-firewall/decisions.jsonl", cache_ttl_s: 300, max_price_vs_catalog: 3, svmRpcUrl: "https://api.devnet.solana.com",
      agents: { REPLACE_WITH_SHA256_HEX_OF_THE_TOKEN: "my-agent" },
      assets: [
        { network: NET, asset: USDC, decimals: 6, usd_per_unit: "1", evm_domain: { name: "USDC", version: "2" } },
        { network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", decimals: 6, usd_per_unit: "1", svm_token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }
      ],
      policy: policy
    };
    return { price: price, calls: calls, lose: lose, normal: normal, cap: cap, budget: budget, policy: policy, config: config };
  }

  // a runaway loop of n identical calls through the real evaluate(); returns how many were signed and for how much
  function loop(policy, priceUsd, n) {
    var pol = JSON.parse(JSON.stringify(policy)); pol.assets = [{ network: NET, asset: USDC.toLowerCase(), decimals: 6, usd_per_unit: "1" }];
    var spends = [], now = 1800000000, signed = 0, total = 0n, first = null, atoms = BigInt(Math.round(priceUsd * 1e6));
    var view = {
      spentUsd6: function (since) { var t = 0n; for (var i = 0; i < spends.length; i++) if (spends[i].ts > since) t += spends[i].u; return t; },
      count: function (since) { var c = 0; for (var i = 0; i < spends.length; i++) if (spends[i].ts > since) c++; return c; },
      pinnedPayee: function () { return null; }, undeliveredCount: function () { return 0; }, seenReplayKey: function () { return false; }
    };
    for (var i = 0; i < n; i++) {
      now += 1;
      var r = P.evaluate({ chain: "evm", network: NET, scheme: "exact", asset: USDC.toLowerCase(), amount: atoms, payee: "0x5e11e40000000000000000000000000000a1c3aa",
        payer: "0x00000000000000000000000000000000000a6e47", validUntil: now + 300, replayKey: "g" + i, host: "loop.example", agent: "my-agent" }, pol, view, now);
      if (r.allow) { signed++; total += r.usd6; spends.push({ ts: now, u: r.usd6 }); } else if (!first) first = r.code;
    }
    return { signed: signed, usd: Number(total) / 1e6, code: first === "AGENT_BUDGET" ? "BUDGET" : first };
  }

  function render() {
    var bad = wrong();
    $("gDown").disabled = $("gCopy").disabled = bad !== null;
    if (bad) { $("gWarn").textContent = bad; return null; }
    var b = build(), err = null;
    try { var chk = JSON.parse(JSON.stringify(b.policy)); chk.assets = b.config.assets; P.checkPolicy(chk); } catch (e) { err = String(e.message || e); }
    var a = loop(b.policy, b.price, 3600), big = loop(b.policy, 0.99, 3600);
    $("gCap").textContent = money(b.cap); $("gBudget").textContent = money(b.budget); $("gNormal").textContent = money(b.normal);
    $("gNo").textContent = money(0.99 * 3600);
    $("gYes").textContent = money(Math.max(a.usd, big.usd));
    $("gLoopA").textContent = "A loop at your usual price (" + money(b.price) + " a call, one a second for an hour): " + a.signed + (a.signed === 1 ? " call" : " calls") + " signed, " + money(a.usd) + ", then refused (" + (a.code || "—") + ").";
    $("gLoopB").textContent = "A loop at $0.99 a call, just under the standard client's $1 limit: " + big.signed + " signed" + (big.code ? ", refused (" + big.code + ")." : ".");
    $("gWarn").textContent = err ? "This policy would not load: " + err : b.price > b.cap ? "One call (" + money(b.price) + ") costs more than you said you can lose (" + money(b.lose) + "): the agent could not buy anything." : b.lose < b.normal ? "Your usual hour (" + money(b.normal) + ") costs more than you said you can lose (" + money(b.lose) + "): the agent will be stopped part-way through a normal hour." : "";
    $("gOut").textContent = JSON.stringify(b.config, null, 2);
    return b;
  }
  $("gWhat").addEventListener("change", function () { var v = $("gWhat").value; if (v !== "custom") $("gPrice").value = v; render(); });
  ["gPrice", "gCalls", "gLose"].forEach(function (id) { $(id).addEventListener("input", function () { if (id === "gPrice") $("gWhat").value = "custom"; render(); }); });
  $("gDown").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify(build().config, null, 2) + "\n"], { type: "application/json" }), a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "config.json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });
  $("gCopy").addEventListener("click", function () {
    var t = JSON.stringify(build().config, null, 2), done = function () { $("gCopy").textContent = "Copied"; setTimeout(function () { $("gCopy").textContent = "Copy"; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, function () {}); else { var ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); done(); } catch (e) {} ta.remove(); }
  });
  render();
})();

// The first screen: the command's Copy button and the recording.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); }, b = $("hCopy"), d = $("clip"), w = $("hWatch");
  b.hidden = false;
  b.addEventListener("click", function () {
    var c = $("hCmd"), say = function (x) { b.textContent = x; setTimeout(function () { b.textContent = "Copy"; }, 1800); };
    // Where the page may not write to the clipboard, the command is selected, so one key press copies it.
    var pick = function () { var r = document.createRange(), s = getSelection(); r.selectNodeContents(c); s.removeAllRanges(); s.addRange(r); var ok = false; try { ok = document.execCommand("copy"); } catch (e) {} say(ok ? "Copied" : "Selected"); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(c.textContent).then(function () { say("Copied"); }, pick); else pick();
  });
  // Without a script, or in a browser without dialogs, the link opens the recording itself.
  if (d.showModal) {
    // A new picture each time, so the recording starts from its beginning and is only fetched when asked for.
    var n = 0;
    w.addEventListener("click", function (e) {
      e.preventDefault();
      var i = new Image(1000, 490); i.alt = "A recording of the console: an agent buys data for $0.01; a page asks for $5 and is refused; a runaway loop is stopped by the hour's budget";
      i.src = "shots/stopped.gif?" + ++n; $("clipI").replaceChildren(i); d.showModal();
    });
    $("clipX").addEventListener("click", function () { d.close(); });
    d.addEventListener("click", function (e) { if (e.target === d) d.close(); });
  }
})();
