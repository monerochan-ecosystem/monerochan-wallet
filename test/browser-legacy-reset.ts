import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { cdp, targetByUrl } from "./cdp.js";
import { ensureHealthyWallet, shopPaymentLinkId } from "./setup.js";
// Browser test: a legacy monero: uri request is gone on every wallet route after RESET.
// 1. Clicks a legacy link, views it on three routes, replaces it with a second link,
//    presses RESET, checks all three routes are clean, and reloads the sidebar.
// 2. Seeds an in-flight execute_start call at [0] ahead of a newer click, verifies the
//    UI shows and resets the new click past it, and restarts background to close it as failed.
// Needs three routed wallets (each run of test/browser-002.ts adds one).
// Usage: SKIP_BRAVE=1 bun test/browser-legacy-reset.ts
await ensureHealthyWallet();
const { ws, send } = await cdp();
const directory = resolve("testdata/legacy-reset");
await rm(directory, { recursive: true, force: true });
await mkdir(directory, { recursive: true });

async function session(targetId: string): Promise<string> {
  return (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
}
async function evaluate(sessionId: string, expression: string): Promise<any> {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "Runtime.evaluate failed");
  return r.result?.value;
}
async function reloadPanel(label: string) {
  await evaluate(panel, "window.__beforeReload = true");
  await send("Page.reload", {}, panel);
  await waitFor(label, async () => {
    try {
      return await evaluate(panel, "!window.__beforeReload && !!window.wallets?.wallets?.length");
    } catch {
      panel = await session((await targetByUrl("sidebar.html")).id).catch(() => panel);
      return false;
    }
  }, Boolean, 20000);
}
// a real mouse click, so the content script and the plate handlers get a trusted event.
async function click(sessionId: string, selector: string) {
  const box = await evaluate(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  if (!box) throw new Error("missing " + selector);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 }, sessionId);
  }
}
async function waitFor<T>(label: string, read: () => Promise<T>, ok: (value: T) => boolean, ms = 10000): Promise<T> {
  const start = Date.now();
  let value = await read();
  while (!ok(value) && Date.now() - start < ms) {
    await Bun.sleep(200);
    value = await read();
  }
  if (!ok(value)) throw new Error(`${label}: ${JSON.stringify(value)}`);
  return value;
}

let panel = await session((await targetByUrl("sidebar.html")).id);
const wallets: { route: string; address: string }[] = await evaluate(panel,
  `window.wallets.wallets.filter(w => w.wallet_route).map(w => ({ route: w.wallet_route, address: w.primary_address }))`);
if (wallets.length < 3) throw new Error("needs three routed wallets; run test/browser-002.ts first. now " + JSON.stringify(wallets));
const routes = wallets.slice(0, 3).map((w) => w.route);
// earlier runs can leave a request open. start clean.
await evaluate(panel, `(async () => {
  const log = window.wallets.actionLogOpened;
  for (const open of log.getActiveByPermissions(["spend"])) await log.dismiss(open.invocationId);
})()`);

const spendLinks = () => evaluate(panel, `window.wallets.actionLogOpened.getActiveByPermissions(["spend"]).map(o => o.link)`);
async function selectRoute(route: string) {
  // the route link is a hash link. setting the hash is the same navigation. the app takes the route on its next frame.
  await evaluate(panel, `location.hash = ${JSON.stringify("#/" + route)}`);
  await waitFor("route " + route, () => evaluate(panel, `(p => [p.identity, p.domain, p.wallet_type, p.wallet_slot].join("/"))(window.walletRouteParams)`), (shown) => shown === route);
  if ((await evaluate(panel, "window.activeWalletPlate")) !== "send") await click(panel, "#send");
  await waitFor("send plate", () => evaluate(panel, `!!document.getElementById("reset-send")`), Boolean);
}
// what the send plate shows on the selected route.
const plate = () => evaluate(panel, `({
  info: !!document.querySelector(".tool-info"),
  amount: document.getElementById("amountInput")?.value ?? null,
  address: document.getElementById("addressInput")?.value ?? null,
})`);

// the shop checkout page, as in browser-001. its pay button gets the legacy uri.
const pageId = (await send("Target.createTarget", { url: `http://127.0.0.1:3003/pay/${shopPaymentLinkId()}` })).targetId;
let exitCode = 0;
try {
const page = await session(pageId);
await waitFor("checkout page", () => evaluate(page, `!!document.querySelector("a.pay-button")`), Boolean, 20000);
async function clickLegacy(address: string, amount: string) {
  const link = `monero:${address}?tx_amount=${amount}`;
  await evaluate(page, `document.querySelector("a.pay-button").href = ${JSON.stringify(link)}`);
  await send("Target.activateTarget", { targetId: pageId });
  await click(page, "a.pay-button");
  await waitFor("request " + amount, spendLinks, (links: string[]) => links.includes(link));
}

const results: { step: string; ok: boolean; seen: unknown }[] = [];
async function expectPlate(label: string, want: { info: boolean; amount: string; address: string }, order = routes) {
  const match = (p: any) => p.info === want.info && p.amount === want.amount && p.address === want.address;
  for (const route of order) {
    await selectRoute(route);
    const step = `${label} on ${route}`;
    const seen = await waitFor(step, plate, match, 5000).catch(plate);
    const ok = match(seen);
    results.push({ step, ok, seen });
    console.log(`${ok ? "PASS" : "FAIL"} ${step} ${ok ? "" : JSON.stringify(seen)}`);
  }
}
const empty = { info: false, amount: "", address: "" };

// 1. a request seen on every route and replaced by a new click: after RESET on one route,
// no route keeps the old or new values, and a sidebar reload stays clean.
const first = { address: wallets[1]!.address, amount: "0.789" };
const second = { address: wallets[2]!.address, amount: "0.456" };
await clickLegacy(first.address, first.amount);
await expectPlate("the first request shows", { info: true, ...first });
await clickLegacy(second.address, second.amount);
await expectPlate("the new click replaces it", { info: true, ...second });
await selectRoute(routes[1]!);
await click(panel, "#reset-send");
await waitFor("requests dismissed", spendLinks, (links: string[]) => links.length === 0);
await expectPlate("after reset, no old values", empty);
await reloadPanel("wallets after reload");
await expectPlate("after reload, clean", empty);

// 2. an interrupted execute_start call from an earlier run sits at [0] ahead of a newer click:
// the UI still shows and resets the new click, and restarting background closes the stuck call as failed.
const zombieId = "00000000-0000-4000-8000-000000000001";
const zombieTimestamp = "2026-12-02T06:37:01.000Z";
const zombieLink = `monero:${first.address}?tx_amount=0.0005`;
await evaluate(panel, `(async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("actionlog", 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction("invocations", "readwrite");
      tx.objectStore("invocations").put({
        invocationId: ${JSON.stringify(zombieId)},
        toolId: "001",
        stage: "executed",
        lastType: "execute_start",
        status: "active",
        timestamp: ${JSON.stringify(zombieTimestamp)},
        amount: "0.0005",
        address: ${JSON.stringify(first.address)},
        no_check: true,
        context_domain: "stasher.news",
        destination_domain: "",
        context_href: "https://stasher.news/",
        found_in: "link",
        link: ${JSON.stringify(zombieLink)},
        linkText: "Open in Monero Wallet",
        wallet_to_send_from_pa: ${JSON.stringify(wallets[0]!.address)},
        events: [
          { id: "z1", type: "session_start", stage: "invoked", toolId: "001", invocationId: ${JSON.stringify(zombieId)}, timestamp: "2026-12-02T06:36:00.000Z", amount: "0.0005", address: ${JSON.stringify(first.address)}, no_check: true, context_domain: "stasher.news", link: ${JSON.stringify(zombieLink)} },
          { id: "z2", type: "accept", stage: "accepted", toolId: "001", invocationId: ${JSON.stringify(zombieId)}, timestamp: "2026-12-02T06:37:00.000Z", amount: "0.0005", address: ${JSON.stringify(first.address)}, wallet_to_send_from_pa: ${JSON.stringify(wallets[0]!.address)} },
          { id: "z3", type: "execute_start", stage: "executed", toolId: "001", invocationId: ${JSON.stringify(zombieId)}, timestamp: ${JSON.stringify(zombieTimestamp)}, amount: "0.0005", address: ${JSON.stringify(first.address)}, wallet_to_send_from_pa: ${JSON.stringify(wallets[0]!.address)} },
        ],
      });
      tx.oncomplete = () => resolve(null);
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
})()`);
await reloadPanel("wallets after zombie seed");
await expectPlate("in-flight [0] is hidden", empty);
await clickLegacy(second.address, second.amount);
const activeBeforeReset = await spendLinks();
const expectedLinks = [zombieLink, `monero:${second.address}?tx_amount=${second.amount}`];
const orderOk = JSON.stringify(activeBeforeReset) === JSON.stringify(expectedLinks);
results.push({ step: "in-flight [0] stays ahead of new click", ok: orderOk, seen: activeBeforeReset });
console.log(`${orderOk ? "PASS" : "FAIL"} in-flight [0] stays ahead of new click ${orderOk ? "" : JSON.stringify(activeBeforeReset)}`);
await expectPlate("new click shows past in-flight [0]", { info: true, ...second });
await click(panel, "#reset-send");
await waitFor("only zombie remains active before restart", spendLinks, (links: string[]) => links.length === 1 && links[0] === zombieLink);
await expectPlate("after reset past in-flight [0], clean", empty);

let bg = await session((await targetByUrl("background.html")).id);
await evaluate(bg, "window.__beforeReload = true");
await send("Page.reload", {}, bg);
await waitFor("background restarted", async () => {
  try {
    if (await evaluate(bg, "!!window.__beforeReload")) return false;
    return await evaluate(panel, `window.wallets.actionLogOpened.callExtensionBackground("worker.getTxLogs", null).then((r) => Array.isArray(r?.tx_logs) && r.tx_logs.length >= 3, () => false)`);
  } catch {
    bg = await session((await targetByUrl("background.html")).id).catch(() => bg);
    return false;
  }
}, Boolean, 25000);
const readZombie = () => evaluate(panel, `(() => {
  const row = window.wallets.actionLogOpened.invocations().find((o) => o.invocationId === ${JSON.stringify(zombieId)});
  return row ? { lastType: row.lastType, status: row.status, ok: row.ok, error: row.error, timestamp: row.timestamp, eventCount: row.events.length, activeSpendCount: window.wallets.actionLogOpened.getActiveByPermissions(["spend"]).length } : null;
})()`);
const recovered = await waitFor("zombie recovered as failed", readZombie, (seen: any) => seen?.lastType === "execute_result" && seen.activeSpendCount === 0, 15000).catch(readZombie);
const recoveredOk = !!recovered &&
  recovered.lastType === "execute_result" &&
  recovered.status === "failed" &&
  recovered.ok === false &&
  recovered.error === "send interrupted" &&
  recovered.timestamp === zombieTimestamp &&
  recovered.eventCount === 4 &&
  recovered.activeSpendCount === 0;
results.push({ step: "background restart closes interrupted execute_start", ok: recoveredOk, seen: recovered });
console.log(`${recoveredOk ? "PASS" : "FAIL"} background restart closes interrupted execute_start ${recoveredOk ? "" : JSON.stringify(recovered)}`);
await reloadPanel("wallets after restart recovery reload");
await expectPlate("after background restart, zombie stays gone", empty);

await Bun.write(resolve(directory, "result.json"), JSON.stringify({ routes, results }, null, 2));
const failed = results.filter((row) => !row.ok);
console.log(failed.length ? `FAIL ${failed.length} of ${results.length} checks` : `PASS all ${results.length} checks`);
exitCode = failed.length ? 1 : 0;
} finally {
  await send("Target.closeTarget", { targetId: pageId }).catch(() => {});
  ws.close();
}
process.exit(exitCode);
