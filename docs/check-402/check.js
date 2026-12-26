// "What would a client sign?": reads a 402 answer and says what the official TypeScript client would do with it.
// The same steps, in the same order, as @x402/core and @x402/evm 2.35.0 with nothing changed in their settings and the exact scheme set up
// for every EVM network. test/check-402.test.ts asks the real client about the same answers. Nothing leaves the page.
(function (root) {
  "use strict";
  // The tokens that client knows without being told: address, symbol, decimals.
  var KNOWN = {
    "eip155:8453": [["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6]],
    "eip155:84532": [["0x036CbD53842c5426634e7929541eC2318f3dCF7e", "USDC", 6]],
    "eip155:1": [["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6]],
    "eip155:11155111": [["0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", "USDC", 6]],
    "eip155:43114": [["0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", "USDC", 6]],
    "eip155:43113": [["0x5425890298aed601595a70AB815c96711a31Bc65", "USDC", 6]],
    "eip155:4326": [["0xFAfDdbb3FC7688494971a79cc65DCa3EF82079E7", "MegaUSD", 18]],
    "eip155:143": [["0x754704Bc059F8C67012fEd69BC8A327a5aafb603", "USDC", 6]],
    "eip155:10143": [["0x534b2f3A21130d7a60830c2Df862319e593943A3", "USDC", 6]],
    "eip155:988": [["0x779Ded0c9e1022225f8E0630b35a9b54bE713736", "USDT0", 6]],
    "eip155:2201": [["0x78Cf24370174180738C5B8E352B6D14c83a6c9A9", "USDT0", 6]],
    "eip155:137": [["0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", 6]],
    "eip155:80002": [["0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582", "USDC", 6]],
    "eip155:42161": [["0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USDC", 6], ["0xD74f5255D557944cf7Dd0E45FF521520002D5748", "USDs", 18]],
    "eip155:421614": [["0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", "USDC", 6]],
    "eip155:31612": [["0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186", "mUSD", 18]],
    "eip155:31611": [["0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503", "mUSD", 18]],
    "eip155:723487": [["0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb", "SBC", 6]],
    "eip155:72344": [["0x33ad9e4BD16B69B5BFdED37D8B5D9fF9aba014Fb", "SBC", 6]],
    "eip155:36900": [["0x9cb8142aEBBcdc60AF7c97Af897A67A8f3CA71C2", "USDC.e", 6]],
    "eip155:190415": [["0x401eCb1D350407f13ba348573E5630B83638E30D", "USDC.e", 6]],
    "eip155:181228": [["0x401eCb1D350407f13ba348573E5630B83638E30D", "USDC.e", 6]],
    "eip155:50": [["0xfA2958CB79b0491CC627c1557F441eF849Ca8eb1", "USDC", 6]],
    "eip155:51": [["0xb5AB69F7bBada22B28e79C8FFAECe55eF1c771D4", "USDC", 6]],
    "eip155:38833": [["0xA5b8BF902b2844dA17d4506cc827F7F1681735E7", "USDC", 6]],
    "eip155:14": [["0xe7cd86e13AC4309349F30B3435a9d337750fC82D", "USDT0", 6]],
    "eip155:42220": [["0xcebA9300f2b948710d2653dD7B07f33A8B32118C", "USDC", 6], ["0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "USDT", 6], ["0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771", "USAT", 6]],
    "eip155:11142220": [["0x01C5C0122039549AD1493B8220cABEdD739BC44E", "USDC", 6]],
    "eip155:1329": [["0xe15fC38F6D8c56aF07bbCBe3BAf5708A2Bf42392", "USDC", 6]],
    "eip155:1328": [["0x4fCF1784B31630811181f670Aea7A7bEF803eaED", "USDC", 6]],
    "eip155:5042": [["0x3600000000000000000000000000000000000000", "USDC", 6]],
    "eip155:5042002": [["0x3600000000000000000000000000000000000000", "USDC", 6]],
    "eip155:1776": [["0xa00C59fF5a080D2b954d0c75e46E22a0c371235a", "USDC", 6]],
    "eip155:1439": [["0x0C382e685bbeeFE5d3d9C29e29E341fEE8E84C5d", "USDC", 6]],
    "eip155:4663": [["0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "USDG", 6]],
    "eip155:43111": [["0xad11a8BEb98bbf61dbb1aa0F6d6F2ECD87b35afA", "USDC.e", 6]],
    "eip155:743111": [["0xD47971C7F5B1067d25cd45d30b2c9eb60de96443", "USDC.e", 6]],
    "eip155:480": [["0x79A02482A880bCE3F13e09Da970dC34db4CD24d1", "USDC", 6]],
    "eip155:4801": [["0x66145f38cBAC35Ca6F1Dfb4914dF98F1614aeA88", "USDC", 6]],
    "eip155:10": [["0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "USDC", 6]],
    "eip155:11155420": [["0x5fd84259d66Cd46123540766Be93DFE6D43130D7", "USDC", 6]],
    "eip155:130": [["0x078D782b760474a361dDA0AF3839290b0EF57AD6", "USDC", 6]],
    "eip155:146": [["0x29219dd400f2Bf60E5a23d13Be72B486D4038894", "USDC", 6]],
    "eip155:999": [["0xb88339CB7199b77E23DB6E890353E22632Ba630f", "USDC", 6]],
    "eip155:57073": [["0x2D270e6886d130D724215A266106e6832161EAEd", "USDC", 6]],
    "eip155:59144": [["0x176211869cA2b568f2A7D4EE941E073a821EE1ff", "USDC", 6]],
    "eip155:81224": [["0xd996633a415985DBd7D6D12f4A4343E31f5037cf", "USDC", 6]],
    "eip155:98866": [["0x222365EF19F7947e5484218551B56bb3965Aa7aF", "USDC", 6]]
  };
  var NAMES = { "eip155:1": "Ethereum", "eip155:8453": "Base", "eip155:42161": "Arbitrum One", "eip155:137": "Polygon", "eip155:43114": "Avalanche", "eip155:42220": "Celo", "eip155:480": "World Chain",
    "eip155:84532": "Base Sepolia", "eip155:11155111": "Ethereum Sepolia", "eip155:421614": "Arbitrum Sepolia", "eip155:80002": "Polygon Amoy", "eip155:43113": "Avalanche Fuji" };
  var TESTNETS = [84532, 11155111, 43113, 10143, 2201, 80002, 421614, 31611, 72344, 181228, 51, 11142220, 1328, 5042002, 1439, 743111];
  var CAP_USD = 1, LIMIT = 200000, isObj = function (x) { return x !== null && typeof x === "object" && !Array.isArray(x); };

  function fromBase64(s) {
    var raw = atob(s.replace(/-/g, "+").replace(/_/g, "/")), b = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) b[i] = raw.charCodeAt(i);
    return new TextDecoder().decode(b);
  }
  /** Finds the request to pay in what was pasted: the header alone, the JSON, or everything curl -i printed. */
  function read(text) {
    var t = String(text).trim();
    if (!t) return { error: "Paste the answer of a paid page first." };
    if (t.length > LIMIT) return { error: "That is too long to be a 402 answer." };
    var head = /^[<>\s]*payment-required\s*:\s*(\S+)/im.exec(t), json = null;
    if (head) { try { json = fromBase64(head[1]); JSON.parse(json); } catch (e) { return { error: "There is a PAYMENT-REQUIRED header, but it is cut short or changed. Copy the whole line." }; } }
    else if (/^[A-Za-z0-9+/=_-]{40,}$/.test(t.replace(/\s+/g, "")) && /^ey/.test(t)) { try { json = fromBase64(t.replace(/\s+/g, "")); JSON.parse(json); } catch (e) { return { error: "This looks like the header, but it is cut short or changed. Copy the whole line." }; } }
    var p = null, z = t.lastIndexOf("}");
    if (json !== null) p = JSON.parse(json);
    else for (var a = t.indexOf("{"), tries = 0; a >= 0 && a < z && p === null && tries < 50; a = t.indexOf("{", a + 1), tries++) {   // other headers may have braces of their own
      try { p = JSON.parse(t.slice(a, z + 1)); } catch (e) { p = null; }
    }
    if (!isObj(p)) return { error: "No request to pay found in this. Paste the PAYMENT-REQUIRED header, the JSON body, or everything that curl -i printed." };
    if (!Array.isArray(p.accepts)) return { error: "This is JSON, but there is no list of ways to pay (accepts) in it." };
    if (p.accepts.length === 0 || !p.accepts.every(isObj)) return { error: "The list of ways to pay (accepts) is empty or broken: no client can pay this." };
    return { page: p };
  }

  var V1 = { base: "eip155:8453", "base-sepolia": "eip155:84532" };      // version 1 calls networks by name
  function known(o) {
    var row = (KNOWN[V1[o.network] || o.network] || []).filter(function (r) { return typeof o.asset === "string" && r[0].toLowerCase() === o.asset.toLowerCase(); })[0];
    return row ? { symbol: row[1], decimals: row[2] } : null;
  }
  var whole = function (x) { return /^\d+$/.test(String(x)); };
  function units(amount, decimals) {               // 990000, 6 -> "0.99"
    var s = String(amount).replace(/^0+(?=\d)/, "").padStart(decimals + 1, "0"), i = s.slice(0, s.length - decimals), f = s.slice(s.length - decimals).replace(/0+$/, "");
    return i.replace(/\B(?=(\d{3})+$)/g, ",") + "." + (f.length < 2 ? f.padEnd(2, "0") : f);
  }
  var netName = function (n) { n = V1[n] || n; return NAMES[n] || given(n); };
  function lasts(s) {                              // in one unit, or two when the first alone would not be true
    var u = [[31536000, "year"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]], say = function (n, w) { return n.toLocaleString("en-US") + " " + w + (n === 1 ? "" : "s"); };
    s = Math.floor(s);
    for (var i = 0; i < u.length; i++) if (s >= u[i][0]) {
      var n = Math.floor(s / u[i][0]), rest = i + 1 < u.length ? Math.floor((s - n * u[i][0]) / u[i + 1][0]) : 0;
      return say(n, u[i][1]) + (rest > 0 && n < 100 ? " " + say(rest, u[i + 1][1]) : "");
    }
    return "0 seconds";
  }
  var given = function (x) { return x === undefined || x === null || x === "" ? "not given" : String(x).slice(0, 80); };

  /** What the client does with it. now: seconds. signs: true, false, or null where this page does not say. */
  function judge(p, now) {
    var refuse = function (why, ask) { return { signs: false, why: why, ask: ask || null }; };
    if (p.x402Version === 1) return { signs: null, why: "The paid page speaks version 1 of x402. What a client does with that depends on how it was set up, so you see only what is asked for.", ask: p.accepts[0] };
    if (p.x402Version !== 2) return refuse("The answer does not say it is version 2 of x402.");
    if (!p.accepts.some(function (o) { return typeof o.network === "string" && typeof o.scheme === "string"; })) return refuse("It does not say on which network or by which scheme to pay.", p.accepts[0]);
    var evm = p.accepts.filter(function (o) { return o.scheme === "exact" && /^eip155:/.test(String(o.network)); });
    if (evm.length === 0) return { signs: null, why: "Every way to pay is on a network or by a scheme not covered here. Covered is the exact scheme on EVM networks, such as Base.", ask: p.accepts[0] };
    var flows = evm.filter(function (o) { var f = o.extra && o.extra.paymentFlow; return f == null || f === "authorization" || f === "upfront" || f === "escrow"; });
    if (flows.length === 0) return refuse("It asks for a payment flow the client does not know.", evm[0]);
    var tokens = flows.filter(known);
    if (tokens.length === 0) return refuse("The client does not know this token, and by default pays only in tokens it knows.", flows[0]);
    var fits = tokens.filter(function (o) { return whole(o.amount) && BigInt(o.amount) <= BigInt(CAP_USD) * 10n ** BigInt(known(o).decimals); });
    if (fits.length === 0) return refuse(tokens.some(function (o) { return whole(o.amount); }) ? "It is above $1, the most the client pays at once by default." : "The amount is not a whole number of the token\u2019s smallest units.", tokens[0]);
    var plain = fits.filter(function (o) { var f = o.extra && o.extra.paymentFlow; return f == null || f === "authorization"; }), o = (plain.length ? plain : fits)[0];
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(o.payTo))) return refuse("The address to be paid is not an address.", o);
    if ((o.extra && o.extra.assetTransferMethod) !== "permit2" && !(o.extra && o.extra.name && o.extra.version)) return refuse("The token\u2019s name and version are missing, and the client cannot sign without them.", o);
    var until = String(now + o.maxTimeoutSeconds);   // as the client counts it: a number is added, a text is glued on
    if (!whole(until) || BigInt(until) >= 1n << 256n) return refuse("How long the payment is good for is missing or is not a whole number.", o);
    return { signs: true, why: "", ask: o, validS: Number(until) - now };
  }

  /** What a person should notice, most important first. */
  function notes(p, v) {
    var o = v.ask, out = [], k = o && known(o); if (!o) return out;
    var said = /\$\s?(\d[\d,]*(?:\.\d+)?)/.exec(String((isObj(p.resource) && p.resource.description) || o.description || "")), raw = p.x402Version === 1 ? o.maxAmountRequired : o.amount;
    if (said && k && whole(raw)) { var asks = Number(raw) / Math.pow(10, k.decimals); if (Math.abs(asks - Number(said[1].replace(/,/g, ""))) > 1e-9) { out.odd = true; out.push("The page describes itself as $" + said[1] + " and asks for $" + units(raw, k.decimals) + ". The client does not compare the two."); } }
    if (typeof o.maxTimeoutSeconds === "string") out.push("The time is text (\u201c" + o.maxTimeoutSeconds.slice(0, 20) + "\u201d), not a number. The client glues it to the end of the current time instead of adding it.");
    if (v.signs && (v.validS > 600 || v.validS <= 0)) out.odd = true;
    if (v.signs && v.validS > 600) out.push("The signature could be used for " + lasts(v.validS) + ". Servers usually ask for about five minutes; the client takes whatever the page says.");
    if (v.signs && v.validS <= 0) out.push("The signature would already be out of date when made, so the payment would fail.");
    if (p.accepts.length > 1) out.push("The page offers " + p.accepts.length + " ways to pay. " + (v.signs ? "The client takes the first one it is able to pay, not the cheapest." : v.signs === null ? "You see the first one." : "What is shown is the one that decided it."));
    if (v.signs) out.push("The client\u2019s own limit, $1, is for one payment. Asked again, the client signs again: nothing in it counts the total.");
    return out;
  }
  var api = { read: read, judge: judge, notes: notes, units: units, known: known, KNOWN: KNOWN };
  root.Check402 = api;
  if (!root.document) return;

  // ------------------------------------------------------------------ the page
  var $ = function (id) { return document.getElementById(id); };
  var PAYEE = "0x7A3fC1b2E9d04c5A8B6e2F1d3C4b5A6978e0D1c2";      // made up
  function sample(change) {
    var o = { scheme: "exact", network: "eip155:8453", amount: "10000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: PAYEE, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } };
    Object.keys(change).forEach(function (k) { o[k] = change[k]; });
    return JSON.stringify({ x402Version: 2, error: "Payment required", resource: { url: "https://weather.example/today", description: "Weather forecast, $0.01 per call" }, accepts: [o] }, null, 2);
  }
  var SAMPLES = { dear: { amount: "990000" }, honest: {}, years: { maxTimeoutSeconds: 315360000 }, token: { asset: "0x1111111111111111111111111111111111111111" }, over: { amount: "1010000" } };
  function line(dl, k, v, code) { var t = document.createElement("dt"), d = document.createElement("dd"); t.textContent = k; if (code) { var c = document.createElement("code"); c.textContent = v; d.appendChild(c); } else d.textContent = v; dl.appendChild(t); dl.appendChild(d); }
  function show() {
    var r = read($("in").value), box = $("out"), dl = $("facts"), ul = $("notes");
    dl.textContent = ""; ul.textContent = "";
    if (r.error) { box.className = "out ask"; $("verdict").textContent = r.error; $("why").textContent = ""; $("noticeH").hidden = true; return; }
    var now = Math.floor(Date.now() / 1000), v = judge(r.page, now), o = v.ask, k = o && known(o), raw = o && (r.page.x402Version === 1 ? o.maxAmountRequired : o.amount);
    var sum = o ? (k && whole(raw) ? "$" + units(raw, k.decimals) : whole(raw) ? String(raw).slice(0, 80) + " smallest units of a token" : "an unreadable amount") : "";
    box.className = "out " + (v.signs ? "yes" : v.signs === false ? "no" : "ask");
    $("verdict").textContent = v.signs ? "It would sign " + sum + "." : v.signs === false ? "It would refuse." : "No verdict.";
    $("why").textContent = v.signs ? "By default, without asking anyone." : v.why;
    if (o) {
      line(dl, "Asks for", sum + (k ? " in " + k.symbol : ""));
      line(dl, "Paid to", given(o.payTo), true);
      line(dl, "Network", netName(o.network) + (TESTNETS.indexOf(Number(String(V1[o.network] || o.network).split(":")[1])) >= 0 ? ", a testnet: test money" : ""));
      if (!k) line(dl, "Token", given(o.asset), true);
      line(dl, "Good for", v.signs ? (v.validS > 0 ? lasts(v.validS) : "no time at all") : typeof o.maxTimeoutSeconds === "number" && o.maxTimeoutSeconds > 0 ? lasts(o.maxTimeoutSeconds) : given(o.maxTimeoutSeconds));
    }
    var n = notes(r.page, v); if (v.signs && !n.odd) box.className = "out fine"; $("noticeH").hidden = n.length === 0;
    n.forEach(function (t) { var li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  }
  $("in").addEventListener("input", show);
  $("samples").addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; $("in").value = sample(SAMPLES[b.getAttribute("data-s")]); show();
    var top = $("out").getBoundingClientRect().top; if (top > window.innerHeight - 160) $("out").scrollIntoView({ block: "center" }); });   // on a phone the answer is below the screen
  $("clear").addEventListener("click", function () { $("in").value = ""; show(); $("in").focus(); });
  $("in").value = sample(SAMPLES.dear); show();
})(typeof window === "undefined" ? globalThis : window);
