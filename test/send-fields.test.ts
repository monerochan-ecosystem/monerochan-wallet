import { expect, spyOn, test } from "bun:test";
import * as walletApi from "@spirobel/monero-wallet-api/unpacked";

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
  const { isMiniHtml } = await import("@spirobel/mininext");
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
    const find = (view: any): any => {
      if (view.values?.includes("reset-send") || view.stringLiterals?.some((s: string) => s.includes("reset-send"))) return view;
      for (const value of view.values?.flat(Infinity) ?? []) if (isMiniHtml(value)) { const found = find(value); if (found) return found; }
    };
    const button = find(sendPlate());
    const click = button.values[button.stringLiterals.findIndex((s: string) => s.endsWith("onclick="))];
    await click();
    expect(cc.selfSpendIsOn()).toBe(false);
    expect(cc.coinControlIsOn()).toBe(false);
    expect(sendPlateContent().renderBackend()).toContain('id="addressInput"');
  } finally {
    cc.forceStandardMode(); select.mockRestore(); parse.mockRestore();
    if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window");
  }
});
