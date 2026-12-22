import { expect, spyOn, test } from "bun:test";
import { isMiniHtml, type MiniHtmlString } from "@spirobel/mininext";
import * as walletApi from "@spirobel/monero-wallet-api/unpacked";

function clickHandler(root: MiniHtmlString, id: string): () => unknown {
  const visit = (view: MiniHtmlString): (() => unknown) | undefined => {
    let built = "";
    for (let i = 0; i < view.values.length; i++) {
      built += view.stringLiterals[i] ?? "";
      const value = view.values[i];
      if (built.endsWith("onclick=") && typeof value === "function") {
        if (built.slice(built.lastIndexOf("<")).includes(`id="${id}"`)) return value as () => unknown;
      }
      built += typeof value === "string" ? value : "";
    }
    for (const value of view.values.flat(Infinity)) {
      if (isMiniHtml(value)) {
        const hit = visit(value);
        if (hit) return hit;
      }
    }
  };
  const fn = visit(root);
  if (!fn) throw new Error(`missing onclick handler for #${id}`);
  return fn;
}

// a spend call fills and locks the send fields. when it ends outside the plate, the fields are empty and editable.
test("a spend call that ends outside the plate leaves empty, editable send fields", async () => {
  await import("../wallet/sidebar/init");
  const { sendPlateContent } = await import("../wallet/sidebar/segments/send");
  const parse = spyOn(walletApi, "parseAddress").mockResolvedValue({ address: "payee" } as walletApi.ParsedAddress);
  const call = (invocationId: string, amount: string) => ({ invocationId, toolId: "001", amount, address: "payee", valid: "valid" });
  const ended = call("outside", "0.1");
  let active: unknown[] = [ended];
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    unlocked: true,
    walletRouteParams: { identity: "main", domain: "no_domain", wallet_type: "single", wallet_slot: "0" },
    wallets: {
      wallets: [{ primary_address: "payer", failed_txs: [], tx_logs: [], spendableInputs: () => [] }],
      connectionStatusOpened: { isConnected: true },
      actionLogOpened: { getActiveByPermissions: () => active, invocations: () => [ended] },
    },
  } });
  // the backend render drops handlers and false attributes. true becomes disabled="".
  const field = (id: string) => sendPlateContent().renderBackend().match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";
  try {
    expect(field("amountInput")).toContain("disabled");
    expect(field("addressInput")).toContain("disabled");
    active = []; // dismissed outside the plate
    const amount = field("amountInput");
    const address = field("addressInput");
    expect(amount).not.toContain("disabled");
    expect(address).not.toContain("disabled");
    expect(amount).toContain('value=""');
    expect(address).toContain('value=""');
    // the legacy rules stay: address-only and zero amounts leave the amount editable. the address stays locked.
    for (const [id, value] of [["address-only", ""], ["zero", "0"]] as const) {
      active = [call(id, value)];
      expect(field("amountInput")).not.toContain("disabled");
      expect(field("addressInput")).toContain("disabled");
    }
  } finally {
    parse.mockRestore();
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});


test("Reset leaves a self spend and returns to an empty standard form", async () => {
  const route = await import("../wallet/sidebar/segments/walletRoute");
  const cc = await import("../wallet/sidebar/segments/coincontrol");
  const { sendPlateContent, sendPlate } = await import("../wallet/sidebar/segments/send");
  const row = { timestamp: 1, inputs_index: ["7"], payments: [], error: "timeout", last_broadcast_at: 1 };
  const wallet = { primary_address: "reset-wallet", cache: { outputs: { "7": { amount: 2_000_000_000_000n } }, pending_spent_utxos: {}, tx_logs: [row] }, tx_logs: [row], failed_txs: [], spendableInputs: () => [{ index_on_blockchain: 7, amount: 2_000_000_000_000n }], getFeeEstimate: async () => ({ fees: [1] }) };
  const select = spyOn(route, "currentlySelectedWallet").mockReturnValue(wallet as never);
  const parse = spyOn(walletApi, "parseAddress").mockResolvedValue({ address: wallet.primary_address } as walletApi.ParsedAddress);
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { wallets: { wallets: [wallet], dismissSendPlate: async () => {}, actionLogOpened: { getActiveByPermissions: () => [], invocations: () => [] } } } });
  try {
    expect(cc.prepareSelfSpend(wallet as never, 0)).toBe(true);
    await Promise.resolve();
    await clickHandler(sendPlate(), "reset-send")();
    expect(cc.selfSpendIsOn()).toBe(false);
    expect(cc.coinControlIsOn()).toBe(false);
    expect(sendPlateContent().renderBackend()).toContain('id="addressInput"');
  } finally {
    cc.forceStandardMode(); select.mockRestore(); parse.mockRestore();
    if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window");
  }
});

// the send plate on a fake window. each wallet is one route; select() picks the route.
async function sendPlateOn(wallets: { primary_address: string }[], active: () => Partial<walletApi.InvocationState>[]) {
  const route = await import("../wallet/sidebar/segments/walletRoute");
  const { sendPlateContent } = await import("../wallet/sidebar/segments/send");
  const parse = spyOn(walletApi, "parseAddress").mockResolvedValue({ address: "payee" } as walletApi.ParsedAddress);
  const full = wallets.map((w) => ({ ...w, failed_txs: [], spendableInputs: () => [] }));
  const select = spyOn(route, "currentlySelectedWallet").mockReturnValue(full[0] as never);
  const dismissed: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { wallets: { actionLogOpened: {
    getActiveByPermissions: (permissions: string[]) => permissions.includes("spend") ? active() : [],
    invocations: (status?: string) => status === "active" ? active() : active(),
    dismiss: async (id: string) => { dismissed.push(id); },
  } } } });
  const view = () => sendPlateContent();
  const html = () => view().renderBackend();
  return {
    view,
    html,
    dismissed,
    field: (id: string) => html().match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "",
    select: (wallet: { primary_address: string }) =>
      select.mockReturnValue(full.find((w) => w.primary_address === wallet.primary_address) as never),
    restore() {
      select.mockRestore();
      parse.mockRestore();
      if (original) Object.defineProperty(globalThis, "window", original);
      else Reflect.deleteProperty(globalThis, "window");
    },
  };
}

// a request shows on every route. when RESET or a new click ends it, no route keeps its values.
test("request values stay on no route after the request ends", async () => {
  const routes = ["route-a", "route-b", "route-c"].map((primary_address) => ({ primary_address }));
  let active: Partial<walletApi.InvocationState>[] = [{ invocationId: "request-on-all-routes", toolId: "001", amount: "0.789", address: "payee", lastType: "session_start" }];
  const plate = await sendPlateOn(routes, () => active);
  try {
    for (const route of routes) {
      plate.select(route);
      expect(plate.field("amountInput")).toContain('value="0.789"');
    }
    active = [];
    for (const route of routes) {
      plate.select(route);
      expect(plate.field("amountInput")).toContain('value=""');
      expect(plate.field("addressInput")).toContain('value=""');
    }
  } finally { plate.restore(); }
});

test("an in-flight send ahead of an open request does not hide the request, hijack the plate, or block coin control dismiss", async () => {
  const { initToolInvocation } = await import("../wallet/sidebar/init");
  const cc = await import("../wallet/sidebar/segments/coincontrol");
  const { lowerButtonIds } = await import("../wallet/sidebar/segments/walletLower");
  let active: Partial<walletApi.InvocationState>[] = [];
  const plate = await sendPlateOn([{ primary_address: "route-a" }], () => active);
  try {
    for (const lastType of ["accept", "execute_start"] as const) {
      cc.forceStandardMode();
      plate.dismissed.length = 0;
      const inFlight: Partial<walletApi.InvocationState> = { invocationId: "00000000-0000-4000-8000-000000000001", toolId: "001", amount: "0.0005", address: "old-payee", lastType, timestamp: "2099-01-01T00:00:00.000Z" };
      const request: Partial<walletApi.InvocationState> = { invocationId: "open-after-" + lastType, toolId: "001", amount: "0.25", address: "payee", lastType: "validate_result", valid: "valid", timestamp: "2026-12-17T00:00:00.000Z" };
      active = [inFlight];
      window.activeWalletPlate = lowerButtonIds.history;
      await initToolInvocation();
      expect(window.activeWalletPlate).toBe(lowerButtonIds.history);
      expect(plate.html()).not.toContain("tool-info");
      expect(plate.field("amountInput")).not.toContain("disabled");
      expect(plate.field("amountInput")).toContain('value=""');
      expect(plate.field("addressInput")).toContain('value=""');

      active = [inFlight, request];
      await initToolInvocation();
      expect(window.activeWalletPlate).toBe(lowerButtonIds.send);
      expect(plate.html()).toContain("tool-info");
      expect(plate.field("amountInput")).toContain('value="0.25"');
      expect(plate.field("addressInput")).toContain('value="payee"');

      // entering coin control retires the open request, not the in-flight send at [0]
      active = [inFlight];
      const click = clickHandler(plate.view(), "openCoinControlButton");
      active = [inFlight, request];
      click();
      expect(cc.coinControlIsOn()).toBe(true);
      expect(plate.dismissed).toEqual([request.invocationId!]);
    }
  } finally {
    cc.forceStandardMode();
    plate.restore();
  }
});
