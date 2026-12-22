import { expect, spyOn, test } from "bun:test";
import * as walletApi from "@spirobel/monero-wallet-api/unpacked";
import * as failure from "../wallet/failedSend";
const now = 1_800_000_000_000;
function cache() { return { outputs: { "7": {} }, pending_spent_utxos: { "7": 0 }, tx_logs: [{ inputs_index: ["7"], error: "timeout", signed_tx: "same", last_broadcast_at: now }] } as any; }
test("internal message-channel errors have a plain explanation without claiming the payment failed", () => {
  const raw = "Error: A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";
  expect(failure.sendFailureMessage(raw)).toBe("The wallet connection was interrupted. Reopen the wallet and check this transaction.");
  expect(failure.sendFailureMessage(new Error("Could not establish connection. Receiving end does not exist."))).toBe(failure.sendFailureMessage(raw));
});
test("node and unknown errors do not expose internal exception text", () => {
  expect(failure.sendFailureMessage("TypeError: Failed to fetch")).toBe("The node did not reply. The transaction may still have been sent.");
  expect(failure.sendFailureMessage("not enough funds")).toBe("Not enough unlocked funds.");
  expect(failure.sendFailureMessage("unhandled internal error 491")).toBe("The wallet could not complete this request. Check this transaction before trying again.");
});

test("failed send holds its inputs until manual release", () => {
  const current = cache();
  current.tx_logs[0].last_broadcast_at = Date.now() - 600_000;
  expect(failure.failedSendState(current, 0, [])).toEqual({ locked: true, merchant: "" });
  current.tx_logs[0].inputs_unlocked = true;
  expect(failure.failedSendState(current, 0, [])).toEqual({ locked: false, merchant: "" });
});
test("a failed local send can still have an accepted or uncertain merchant submission", () => {
  expect(failure.failedSendState(cache(), 0, [{ handover: { ok: true } }]).merchant).toContain("accepted");
  expect(failure.failedSendState(cache(), 0, [{ handover: { ok: false } }]).merchant).toContain("may have accepted");
});
test("manual unlock is not offered for inputs reserved by a newer transaction or seen spent", () => {
  const current = cache(); current.pending_spent_utxos["7"] = 1;
  expect(failure.failedSendState(current, 0, []).locked).toBe(false);
  current.pending_spent_utxos["7"] = 0; current.outputs["7"].spent_in_tx_hash = "mined";
  expect(failure.failedSendState(current, 0, []).locked).toBe(false);
});

test("input recovery follows the current reservation and keeps a link after release", () => {
  const current = cache();
  expect(failure.inputRecovery(current, "7")).toEqual({ index: 0, locked: true });

  current.tx_logs[0].inputs_unlocked = true;
  delete current.pending_spent_utxos["7"];
  expect(failure.inputRecovery(current, "7")).toEqual({ index: 0, locked: false });

  current.tx_logs.push({ inputs_index: ["7"], last_broadcast_at: null });
  current.pending_spent_utxos["7"] = 1;
  expect(failure.inputRecovery(current, "7")).toBeUndefined();

  current.tx_logs[1].signed_tx = "same";
  expect(failure.inputRecovery(current, "7")).toEqual({ index: 1, locked: true });
  current.tx_logs[1].broadcast_accepted = true;
  expect(failure.inputRecovery(current, "7")).toBeUndefined();
  delete current.tx_logs[1].broadcast_accepted;

  current.tx_logs[1].error = "send interrupted before broadcast";
  current.tx_logs[1].inputs_unlocked = false;
  expect(failure.inputRecovery(current, "7")).toEqual({ index: 1, locked: true });
  delete current.tx_logs[1].error;
  current.tx_logs[1].inputs_unlocked = true;
  expect(failure.inputRecovery(current, "7")).toEqual({ index: 1, locked: false });
  current.outputs["7"].spent_in_tx_hash = "mined";
  expect(failure.inputRecovery(current, "7")).toBeUndefined();
});

function recoveryCache() {
  const failed: walletApi.TxLog = {
    inputs_index: ["7", "8"], payments: [{ address: "merchant", amount: "3" }],
    node_url: "", height: 10, timestamp: now, last_broadcast_at: now,
    error: "timeout", signed_tx: "original", inputs_unlocked: true,
  };
  const sweep: walletApi.TxLog = {
    ...failed, inputs_index: ["8", "7"], signed_tx: "different",
    payments: [{ address: "wallet", amount: "0" }],
    error: undefined, inputs_unlocked: false, broadcast_accepted: true,
  };
  const current: walletApi.ScanCache = {
    outputs: {}, own_key_images: {}, scanned_ranges: [], daemon_height: 10,
    primary_address: "wallet",
    subaddresses: [{ address: "wallet-subaddress", minor: 1, created_at_height: 0, created_at_timestamp: now }],
    tx_logs: [failed, sweep],
  };
  return { current, failed, sweep };
}

test("an accepted self spend links to one released failed row with the same inputs", () => {
  const { current, failed, sweep } = recoveryCache();
  const links = failure.selfSpendLinks(current);
  expect(links.get(0)).toEqual({ selfSpend: 1 });
  expect(links.get(1)).toEqual({ original: 0 });
  expect(walletApi.txFailed(failed)).toBe(true);

  current.tx_logs = [failed, { ...sweep, payments: [{ address: "wallet-subaddress", amount: "0" }] }];
  expect(failure.selfSpendLinks(current).get(0)).toEqual({ selfSpend: 1 });
  for (const other of [
    { ...sweep, broadcast_accepted: false },
    { ...sweep, inputs_index: ["7"] },
    { ...sweep, payments: [{ address: "different-wallet", amount: "0" }] },
    { ...sweep, payments: [{ address: "wallet", amount: "1" }] },
    { ...sweep, signed_tx: failed.signed_tx },
  ]) {
    current.tx_logs = [failed, other];
    expect(failure.selfSpendLinks(current).size).toBe(0);
  }

  current.tx_logs = [{ ...failed, inputs_unlocked: false }, sweep];
  expect(failure.selfSpendLinks(current).size).toBe(0);
  current.tx_logs = [failed, { ...failed, signed_tx: "another failed send" }, sweep];
  expect(failure.selfSpendLinks(current).size).toBe(0);
  current.tx_logs = [sweep];
  expect(failure.selfSpendLinks(current).size).toBe(0);
});

test("an accepted self spend links to a build failure that released inputs automatically", () => {
  const { current, failed, sweep } = recoveryCache();
  const original = { ...failed, last_broadcast_at: null, error: "Error: test build failure" };
  delete original.inputs_unlocked;
  delete original.signed_tx;
  current.tx_logs = [original];
  current.outputs["7"] = {} as walletApi.Output;
  current.outputs["8"] = {} as walletApi.Output;
  current.pending_spent_utxos = {};

  expect(failure.selfSpendInputs(current, 0)).toEqual(["7", "8"]);
  current.tx_logs.push(sweep);
  const links = failure.selfSpendLinks(current);
  expect(links.get(0)).toEqual({ selfSpend: 1 });
  expect(links.get(1)).toEqual({ original: 0 });
});

test("self spend prepares the whole input set or refuses the draft", () => {
  const current = cache();
  current.outputs["8"] = {};
  current.tx_logs[0].inputs_index.push("8");
  expect(failure.selfSpendInputs(current, 0)).toEqual(["7", "8"]);
  current.pending_spent_utxos["8"] = 1;
  expect(failure.selfSpendInputs(current, 0)).toEqual([]);
  delete current.pending_spent_utxos["8"];
  current.outputs["8"].spent_in_tx_hash = "mined";
  expect(failure.selfSpendInputs(current, 0)).toEqual([]);
});

test("self spend waits for release and sweeps only the original inputs to the wallet", async () => {
  await import("../wallet/sidebar/init");
  const { coinControlSendReady, forceStandardMode, prepareSelfSpend, submitCoinControl } =
    await import("../wallet/sidebar/segments/coincontrol");
  const current = cache();
  current.outputs["7"] = { index_on_blockchain: 7, amount: 10n };
  current.outputs["8"] = { index_on_blockchain: 8, amount: 20n };
  const address = "wallet-primary";
  const wallet = {
    primary_address: address,
    cache: current,
    getFeeEstimate: async () => ({ fees: [0] }),
    spendableInputs: () => Object.entries(current.outputs)
      .filter(([id]) => !walletApi.isInputLocked(current, id))
      .map(([, output]) => output),
  } as unknown as walletApi.ScanCacheOpened;
  const sweep = spyOn({ send: async (_params: unknown) => {} }, "send");
  const parse = spyOn(walletApi, "parseAddress").mockResolvedValue({ address } as walletApi.ParsedAddress);
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    unlocked: true,
    walletRouteParams: { identity: "main", domain: "no_domain", wallet_type: "single", wallet_slot: "0" },
    wallets: { wallets: [wallet], connectionStatusOpened: { isConnected: true }, sweepSignSend: sweep },
  } });
  try {
    expect(prepareSelfSpend(wallet, 0)).toBe(true);
    await Bun.sleep(0);
    expect(coinControlSendReady(false)).toBe(false);
    await submitCoinControl(() => {}, async () => {}, null);
    expect(sweep).not.toHaveBeenCalled();
    current.tx_logs[0].inputs_unlocked = true;
    expect(coinControlSendReady(false)).toBe(true);
    current.tx_logs.push({ inputs_index: ["8"], error: "timeout", signed_tx: "second", last_broadcast_at: now });
    current.outputs["8"].spent_in_tx_hash = "mined";
    expect(prepareSelfSpend(wallet, 1)).toBe(false);
    expect(coinControlSendReady(false)).toBe(false);
    await submitCoinControl(() => {}, async () => {}, null);
    expect(sweep).not.toHaveBeenCalled();

    expect(prepareSelfSpend(wallet, 0)).toBe(true);
    await Bun.sleep(0);
    expect(coinControlSendReady(false)).toBe(true);
    await submitCoinControl(() => {}, async () => {}, null);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(sweep).toHaveBeenCalledWith({ primary_address: address, address, input_indexes: ["7"] });
  } finally {
    forceStandardMode();
    parse.mockRestore();
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
test("the warning does not promise that a local node hides conflicting transactions", () => {
  expect(failure.doubleSpendWarning).toContain("key image");
  expect(failure.doubleSpendWarning).toContain("real input");
  expect(failure.doubleSpendWarning).toContain("peers");
});
test("handover retry requires verified merchant links and the matching signed transaction", () => {
  const base = { id: "e", timestamp: "2026-11-25T00:00:00Z", invocationId: "call", toolId: "001" } as const;
  const validation = {
    ...base, type: "validate_result", stage: "validated", address: "payee",
    successUrl: "https://merchant.test/receipt", handoverUrl: "https://merchant.test/handover",
  } as const;
  const execute = { ...base, type: "execute_start", stage: "executed", address: "payee" } as const;
  const failed = { ...base, type: "execute_result", stage: "executed", ok: false, sent: false } as const;
  const call = {
    ...base, valid: "valid" as const, lastType: "execute_result" as const, wallet_to_send_from_pa: "payer",
    events: [validation, execute, failed],
  };
  const payer = { primary_address: "payer", tx_logs: [{ invocationId: "call", signed_tx: "signed" }] };
  expect(failure.handoverRetryHint(call, [payer])).toBe("merchant receipt unconfirmed");

  const sent = { ...call, events: [validation, execute, { ...failed, sent: true }] };
  expect(failure.handoverRetryHint(sent, [payer])).toBe("transaction sent, merchant receipt unconfirmed");

  expect(failure.handoverRetryHint(call, [{ ...payer, tx_logs: [{ invocationId: "call" }] }])).toBe("");
  expect(failure.handoverRetryHint(call, [{ ...payer, tx_logs: [{ invocationId: "other", signed_tx: "signed" }] }])).toBe("");
  expect(failure.handoverRetryHint(call, [{ ...payer, primary_address: "other" }])).toBe("");
  expect(failure.handoverRetryHint({ ...call, events: [execute, failed] }, [payer])).toBe("");
  expect(failure.handoverRetryHint({ ...call, lastType: "dismiss" }, [payer])).toBe("");
  expect(failure.handoverRetryHint({ ...call, events: [validation, { ...execute, address: "other" }, failed] }, [payer])).toBe("");
  expect(failure.handoverRetryHint({ ...call, events: [...call.events, { ...failed, ok: true }] }, [payer])).toBe("");
});

test("send status follows the saved broadcast attempt and either node's acceptance", () => {
  expect(failure.sendStatus({})).toEqual({ message: "preparing transaction", style: "neutral" });
  expect(failure.sendStatus({ last_broadcast_at: null })).toEqual({ message: "preparing transaction", style: "neutral" });
  expect(failure.sendStatus({ last_broadcast_at: now })).toEqual({ message: "awaiting node reply", style: "neutral" });
  expect(failure.sendStatus({ broadcast_accepted: true, error: "timeout" })).toEqual({ message: "successfully sent transaction", style: "success" });
});


test("the TxLog detail explains a fetch failure and keeps the saved transaction facts", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx } = await import("../wallet/actionlog/page");
  const current = recoveryCache().current;
  const rows = spyOn(init, "actionLogWallets").mockReturnValue([
    { primary_address: "wallet", cache: current, tx_logs: current.tx_logs },
  ] as unknown as ReturnType<typeof init.actionLogWallets>);
  const opened = spyOn(init, "actionLogWalletsOpened").mockReturnValue(null);
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null } });
  try {
    for (const fields of [
      { error: "TypeError: Failed to fetch" },
      { error: undefined, sendResult: { status: "Failed", reason: "Failed to fetch" } },
      { error: "TypeError: Failed to fetch", broadcast_accepted: true },
    ]) {
      current.tx_logs = [{ ...recoveryCache().failed, ...fields } as walletApi.TxLog];
      const before = structuredClone(current);
      rows.mockReturnValue([{ primary_address: "wallet", cache: current, tx_logs: current.tx_logs, transactions: [] }] as unknown as ReturnType<typeof init.actionLogWallets>);
      const view = actionLogTx({ wallet: "wallet", index: "0" }).renderBackend();
      expect(view).toContain("The node did not reply. The transaction may still have been sent.");
      expect(view).not.toContain("Failed to fetch");
      expect(view).toContain(fields.broadcast_accepted ? "accepted for broadcast" : "failed");
      expect(current).toEqual(before);
    }
  } finally {
    rows.mockRestore();
    opened.mockRestore();
    if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
    else Reflect.deleteProperty(globalThis, "document");
  }
});


test("sending a self spend clears its mode before the node reply", async () => {
  const route = await import("../wallet/sidebar/segments/walletRoute");
  const cc = await import("../wallet/sidebar/segments/coincontrol");
  const current = cache();
  current.tx_logs[0].inputs_unlocked = true;
  current.outputs["7"] = { index_on_blockchain: 7, amount: 2_000_000_000_000n };
  const wallet = { primary_address: "wallet", cache: current, spendableInputs: () => [current.outputs["7"]], getFeeEstimate: async () => ({ fees: [1] }) };
  const select = spyOn(route, "currentlySelectedWallet").mockReturnValue(wallet as any);
  const connect = spyOn(route, "connectedToNode").mockReturnValue(true);
  const parse = spyOn(walletApi, "parseAddress").mockResolvedValue({ address: "wallet" } as any);
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  const reply = Promise.withResolvers<void>();
  let request: unknown;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { unlocked: true, wallets: { sweepSignSend: (p: unknown) => { request = p; return reply.promise; } } } });
  try {
    expect(cc.prepareSelfSpend(wallet as any, 0)).toBe(true);
    await Promise.resolve(); await Promise.resolve();
    const sending = cc.submitCoinControl(() => {}, async () => {}, null);
    expect(request).toEqual({ primary_address: "wallet", address: "wallet", input_indexes: ["7"] });
    expect(cc.selfSpendIsOn()).toBe(false);
    expect(cc.coinControlIsOn()).toBe(false);
    reply.resolve(); await sending;
  } finally {
    reply.resolve(); cc.forceStandardMode(); select.mockRestore(); connect.mockRestore(); parse.mockRestore();
    if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
  }
});
