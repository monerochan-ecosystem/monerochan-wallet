import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { cdp, ensureSidePanel, targetByUrl } from "./cdp";

// use a test extension profile. the checkout and accounts belong to this run.
const directory = resolve("testdata/authorize");
await rm(directory, { recursive: true, force: true });
await mkdir(directory, { recursive: true });
const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
const port = listener.port;
listener.stop(true);
const origin = `http://127.0.0.1:${port}`;
const server = Bun.spawn([process.execPath, "--no-env-file",
  resolve("../monero-wallet-api/walletless-checkout/checkout.ts")], {
  cwd: directory, stderr: Bun.file(resolve(directory, "checkout.log")), stdout: "ignore",
  env: { ...process.env, NODE_ENV: "production", CHECKOUT_DB: resolve(directory, "checkout.sqlite"), CHECKOUT_PORT: String(port),
    MONERO_NODE_URL: "http://127.0.0.1:18081", MONERO_VIEW_KEY: "", MONERO_PRIMARY_ADDRESS: "" },
});
async function waitFor<T>(label: string, get: () => Promise<T>): Promise<NonNullable<T>> {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const value = await get();
    if (value) return value;
    await Bun.sleep(100);
  }
  throw new Error("Timed out waiting for " + label);
}
try {
  await waitFor("signup route", async () => {
    if (server.exitCode !== null) throw new Error("checkout stopped; see testdata/authorize/checkout.log");
    return fetch(origin + "/signup").then(r => r.ok).catch(() => false);
  });
  const browser = await cdp();
  try {
    const page = (await browser.send("Target.createTarget", { url: origin + "/signup" })).targetId;
    const attach = async (targetId: string) =>
      (await browser.send("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
    await ensureSidePanel(browser.send);
    const panelId = (await targetByUrl("sidebar.html")).id;
    const panel = await attach(panelId);
    const shop = await attach(page);
    async function read(session: string, expression: string) {
      const value = await browser.send("Runtime.evaluate", { expression, returnByValue: true }, session);
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description ?? value.exceptionDetails.text);
      return value.result.value;
    }
    async function click(session: string, selector: string) {
      await browser.send("Target.activateTarget", { targetId: session === panel ? panelId : page });
      const pos = await waitFor(selector, () => read(session, `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.disabled || el.classList.contains("inactive-action-button")) return;
        el.scrollIntoView({block:"center"});
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        return el.contains(document.elementFromPoint(x, y)) && { x, y };
      })()`));
      if (session === shop && selector.startsWith("a[")) {
        await read(shop, `document.querySelector(${JSON.stringify(selector)}).focus()`);
        for (const type of ["rawKeyDown", "keyUp"])
          await browser.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, shop);
        return;
      }
      for (const type of ["mousePressed", "mouseReleased"])
        await browser.send("Input.dispatchMouseEvent", { type, ...pos, button: "left", clickCount: 1 }, session);
    }
    const navigate = async (path: string) => {
      const navigation = await browser.send("Page.navigate", { url: origin + path }, shop);
      await waitFor("new checkout document", async () => {
        const tree = await browser.send("Page.getFrameTree", {}, shop);
        return tree.frameTree.frame.loaderId === navigation.loaderId &&
          await read(shop, 'document.readyState === "complete"');
      });
    };
    const dashboard = (address: string) => waitFor("dashboard for " + address, () =>
      read(shop, `location.pathname === "/dashboard" && document.body.innerText.includes(${JSON.stringify(address)})`));
    const logout = () => click(shop, 'form[action="/logout"] button');
    const ready = await waitFor("wallet or onboarding", () =>
      read(panel, 'window.wallets?.wallets?.length || (document.getElementById("generate") && "new")'));
    if (ready === "new") {
      await click(panel, "#generate");
      await waitFor("generated test seed", () => read(panel, '!!document.querySelector("#word1")'));
      await click(panel, "#finish-setup");
      await waitFor("wallet route", () => read(panel, "window.wallets?.wallets?.length"));
    }
    const checkShareRoute = async (slot: number) => {
      const route = `main/localhost/single/${slot}`;
      const before = await read(panel, 'location.hash');
      const existing = await read(panel, `window.wallets.wallets.some(wallet => wallet.wallet_route === ${JSON.stringify(route)})`);
      assert.equal(await read(panel, 'document.getElementById("shareWalletRoute")?.textContent.trim()'), `${existing ? "" : "Create "}${route}`);
      assert.equal(await read(panel, 'document.getElementById("acceptShareWallet")?.textContent.trim()'), "ACCEPT");
      assert.equal(await read(panel, 'document.getElementById("acceptShareWallet")?.disabled'), false);
      const hint = await read(panel, 'document.querySelector(".tool-info:has(#acceptShareWallet) .tool-hint")?.textContent.trim()');
      assert.equal(hint, !existing
        ? "Accept creates this route and shares its view key with localhost."
        : before !== "#/" + route
          ? "A different wallet route is selected. Accept shares the requested route's view key with localhost."
          : "Accept shares this route's view key with localhost.");
      assert.equal(await read(panel, 'document.querySelectorAll(".tool-info:has(#acceptShareWallet) button").length'), 2);
      assert.equal(await read(panel, 'location.hash'), before);
      if (!existing) assert.equal(await read(panel, `window.wallets.wallets.some(wallet => wallet.wallet_route === ${JSON.stringify(route)})`), false);
    };
    // the valid share call of this sign-up page, with its form in the plate.
    const shareRequest = (slot: number) => waitFor("share request for slot " + slot, () => read(panel,
      `window.wallets?.actionLogOpened?.getActiveByPermissions(["share_view"]).some(call =>
        call.context_href === ${JSON.stringify(origin + "/signup?slot=" + slot)} && call.valid === "valid") &&
       !!document.getElementById("shareWalletRoute")`));
    const addresses: string[] = [];
    for (const slot of [0, 1]) {
      await navigate("/signup?slot=" + slot);
      await click(shop, `a[href*="monerochan002_create_and_share_viewkey_slot_${slot}"]`);
      await shareRequest(slot);
      await checkShareRoute(slot);
      await click(panel, "#acceptShareWallet");
      const address = await waitFor("domain wallet", () => read(panel,
        `window.wallets?.wallets?.find(w => w.wallet_route === "main/localhost/single/${slot}")?.primary_address`));
      await dashboard(address);
      assert.equal(await read(panel, 'location.hash'), `#/main/localhost/single/${slot}`);
      addresses.push(address);
      await logout();
      await waitFor("signed out", () => read(shop, 'location.pathname !== "/dashboard"'));
    }
    assert.notEqual(addresses[0], addresses[1]);
    await read(panel, 'location.hash = "/main/no_domain/single/0"');
    await waitFor("ineligible main route", () => read(panel, 'window.walletRouteParams?.domain === "no_domain"'));
    // pick a route in the authorize dropdown, as a user does.
    const pick = (route: string) => read(panel, `(() => {
      const select = document.querySelector(".authorize-plate select");
      select.value = ${JSON.stringify(route)};
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    for (const slot of [1, 0]) {
      await navigate("/login");
      assert.equal(await read(shop, `!!document.querySelector('a[href="/signup"]')`), true);
      const link = await waitFor("new login link", () => read(shop, `document.querySelector('a[href*="monerochan003_authorize_"]')?.href`));
      const routeBeforeClick = await read(panel, 'location.hash');
      await click(shop, 'a[href*="monerochan003_authorize_"]');
      const challenge = new URL(link).hash.split("_").pop();
      await waitFor("wallet selection for this challenge", () => read(panel,
        `window.wallets?.actionLogOpened?.getActiveByPermissions(["authorize"])[0]?.challenge === ${JSON.stringify(challenge)} &&
         !!document.querySelector(".authorize-plate select")`));
      assert.equal(await read(panel, 'location.hash'), routeBeforeClick);
      assert.equal(await read(panel, 'document.querySelector(".authorize-plate > .tool-label")?.textContent.trim()'), "authorize wallet");
      assert.equal(await read(panel, `document.querySelector(".authorize-plate").textContent.includes(${JSON.stringify(challenge)})`), false);
      if (slot === 1) {
        const detailUrl = await read(panel, `chrome.runtime.getURL("actionlog.html") + "#/invo/" +
          window.wallets.actionLogOpened.getActiveByPermissions(["authorize"])[0].invocationId`);
        const detailId = (await browser.send("Target.createTarget", { url: detailUrl })).targetId;
        const detail = await attach(detailId);
        await waitFor("challenge in action log detail", () => read(detail,
          `document.body?.innerText.includes(${JSON.stringify(challenge)})`));
        await browser.send("Target.closeTarget", { targetId: detailId });
        assert.equal(await read(panel, 'document.getElementById("authorizeWallet")?.tagName'), "BUTTON");
        assert.equal(await read(panel, 'document.getElementById("authorizeWallet")?.disabled'), true);
        assert.equal(await read(panel, 'document.querySelector(".authorize-plate")?.textContent.includes("This route cannot sign in here. Use a route for localhost, where you clicked the link.")'), true);
      }
      assert.equal(await read(panel, `document.querySelector('.authorize-plate option[value="main/no_domain/single/0"]').disabled`), true);
      assert.equal(await read(panel, `document.querySelector('.authorize-plate option[value="main/localhost/single/${slot}"]').disabled`), false);
      const expectedWalletOptions = await read(panel, 'window.wallets.wallets.map(wallet => wallet.wallet_route)');
      const choice = await read(panel, `(s => ({ wallets: [...s.options].map(o => o.value), initial: s.value }))(document.querySelector(".authorize-plate select"))`);
      await pick(`main/localhost/single/${slot}`);
      assert.deepEqual(choice.wallets, expectedWalletOptions);
      assert.equal(choice.initial, slot === 1 ? "main/no_domain/single/0" : "main/localhost/single/1");
      await waitFor("main route follows authorize choice", () => read(panel,
        `location.hash === "#/main/localhost/single/${slot}" &&
         document.querySelector(".authorize-plate select")?.value === "main/localhost/single/${slot}" &&
         document.getElementById("authorizeWallet")?.disabled === false`));
      await click(panel, 'a.wallet-route-link[href*="/main/no_domain/single/0"]');
      await waitFor("no-domain route stays available", () => read(panel,
        `location.hash === "#/main/no_domain/single/0" &&
         document.querySelector(".authorize-plate select")?.value === "main/no_domain/single/0" &&
         document.getElementById("authorizeWallet")?.disabled === true`));
      await read(panel, 'document.getElementById("authorizeWallet").click()');
      assert.equal(await read(panel, `window.wallets.actionLogOpened.getActiveByPermissions(["authorize"]).find(call => call.challenge === ${JSON.stringify(challenge)})?.lastType`), "validate_result");
      await pick(`main/localhost/single/${slot}`);
      await waitFor("eligible wallet reselected", () => read(panel,
        `document.querySelector(".authorize-plate select")?.value === "main/localhost/single/${slot}" &&
         document.getElementById("authorizeWallet")?.disabled === false`));
      assert.equal(await read(panel, 'document.querySelectorAll(".wallet-route-link.selected-wallet-route").length'), 1);
      assert.equal(await read(panel, 'document.querySelector(".wallet-route-link.selected-wallet-route")?.textContent.trim()'), `main/localhost/single/${slot}`);
      await waitFor("selected primary address shown in authorize plate", () => read(panel,
        `[...document.querySelectorAll(".authorize-plate output")].some(el =>
          el.textContent.trim() === ${JSON.stringify(addresses[slot])})`));
      await click(panel, '#authorizeWallet');
      await dashboard(addresses[slot]!);
      assert.equal(await read(shop, 'document.cookie.includes("checkout_")'), false);
      await logout();
      await waitFor("signed out", () => read(shop, 'location.pathname !== "/dashboard"'));
    }
    // the login loop ends on route 0. a share for route 1 then shows the mismatch hint.
    await navigate("/signup?slot=1");
    // a share link to another origin is invalid. accept is disabled, so the hint must not offer it.
    await read(shop, `document.body.insertAdjacentHTML("beforeend",
      '<a id="other-origin" href="http://localhost:${port}/signup#monerochan002_create_and_share_viewkey_slot_0_challenge_1">share</a>')`);
    await click(shop, 'a[id="other-origin"]');
    await waitFor("invalid share hint", () => read(panel,
      'document.querySelector(".tool-info:has(#acceptShareWallet) .tool-hint")?.textContent.trim() === "This share link is invalid."'));
    assert.equal(await read(panel, 'document.getElementById("acceptShareWallet").disabled'), true);
    await click(panel, "#dismissShareWallet");
    await waitFor("invalid share dismissed", () => read(panel, '!document.getElementById("acceptShareWallet")'));
    await click(shop, 'a[href*="monerochan002_create_and_share_viewkey_slot_1_challenge_"]');
    await shareRequest(1);
    await checkShareRoute(1);
    await click(panel, "#acceptShareWallet");
    await dashboard(addresses[1]!);
    await logout();
    await waitFor("repeat share signed out", () => read(shop, 'location.pathname === "/login" && document.readyState === "complete"'));
    // the payment links shop is localhost too and counts its slots from 0. stay far from them, or browser-002 gets no new route.
    const newSlot = await read(panel, 'Math.max(999, ...window.wallets.wallets.filter(wallet => wallet.wallet_route?.startsWith("main/localhost/single/")).map(wallet => Number(wallet.wallet_route.split("/").pop()))) + 1');
    await navigate("/signup?slot=" + newSlot);
    const routeBeforeNewShare = await read(panel, 'location.hash');
    await click(shop, `a[href*="monerochan002_create_and_share_viewkey_slot_${newSlot}_challenge_"]`);
    await shareRequest(newSlot);
    assert.equal(await read(panel, 'location.hash'), routeBeforeNewShare);
    await checkShareRoute(newSlot);
    await click(panel, "#acceptShareWallet");
    const newAddress = await waitFor("created route", () => read(panel,
      `window.wallets.wallets.find(wallet => wallet.wallet_route === "main/localhost/single/${newSlot}")?.primary_address`));
    await dashboard(newAddress);
    assert.equal(await read(panel, 'location.hash'), `#/main/localhost/single/${newSlot}`);
    await logout();
    await Bun.write(resolve(directory, "result.json"), JSON.stringify({ wallets: addresses, newSlot, newAddress }));
    await browser.send("Target.closeTarget", { targetId: page });
    console.log("PASS: signup and login for two domain wallets; selection follows the main route and ineligible wallets cannot authorize");
  } finally {
    browser.ws.close();
  }
} finally {
  server.kill();
  await server.exited;
}
