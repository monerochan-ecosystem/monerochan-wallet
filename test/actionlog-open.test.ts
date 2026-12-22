import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { isMiniHtml, type MiniHtmlString } from "@spirobel/mininext";
import {
  actionLogPageUrl,
  openActionLogPage,
  toggleActionLogPage,
} from "../wallet/actionlog/open";

const base = "chrome-extension://test-wallet/actionlog.html";
const originalBrowser = Object.getOwnPropertyDescriptor(globalThis, "browser");
let tabs: { id: number; url: string }[] = [];
let opened: string[] = [];
let updated: (string | undefined)[] = [];

beforeAll(() => {
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: {
      runtime: { getURL: (path: string) => new URL(path, base).href },
      tabs: {
        query: async () => tabs,
        create: async ({ url }: { url: string }) => {
          opened.push(url);
          tabs.push({ id: opened.length, url });
        },
        remove: async (ids: number[]) => {
          tabs = tabs.filter((tab) => !ids.includes(tab.id));
        },
        update: async (id: number, changes: { url?: string }) => {
          const tab = tabs.find((tab) => tab.id === id);
          if (tab && changes.url) tab.url = changes.url;
          updated.push(changes.url);
        },
      },
    },
  });
});

afterAll(() => {
  if (originalBrowser) Object.defineProperty(globalThis, "browser", originalBrowser);
  else Reflect.deleteProperty(globalThis, "browser");
});

beforeEach(() => {
  tabs = [];
  opened = [];
  updated = [];
});

test("a new action log receives the selected wallet as its default", () => {
  const url = new URL(actionLogPageUrl(undefined, "wallet-a"));
  expect(url.searchParams.get("wallet")).toBe("wallet-a");
  expect(url.hash).toBe("#/");
  expect(new URL(actionLogPageUrl()).search).toBe("");
});

test("a new detail page receives the selected wallet", async () => {
  await openActionLogPage("call-1", "wallet-b");
  const url = new URL(opened[0]!);
  expect(url.searchParams.get("wallet")).toBe("wallet-b");
  expect(url.hash).toBe("#/invo/call-1");
});

test("visiting an open log changes only the route and keeps the page state", async () => {
  tabs = [{ id: 1, url: `${base}?wallet=wallet-a#/` }];
  await openActionLogPage("call-2", "wallet-b");
  expect(opened).toEqual([]);
  expect(updated).toEqual([`${base}?wallet=wallet-a#/invo/call-2`]);
  await openActionLogPage(undefined, "wallet-c");
  expect(updated[1]).toBe(`${base}?wallet=wallet-a#/`);
});

test("opening a txlog detail uses its wallet and transaction index", async () => {
  const { openActionLogTx } = await import("../wallet/actionlog/open");
  await openActionLogTx("wallet-b", 7);
  expect(opened).toEqual([`${base}?wallet=wallet-b#/tx/wallet-b/7`]);
  await openActionLogTx("wallet-a", 4);
  expect(updated).toEqual([`${base}?wallet=wallet-b#/tx/wallet-a/4`]);
});

test("the Self Spend button opens the SDK sidebar for its TxLog row", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx } = await import("../wallet/actionlog/page");
  const wallet = "wallet-b";
  const tx_logs = [{ inputs_index: ["7"], error: "timeout", timestamp: 1, last_broadcast_at: 1 }];
  const cache = { outputs: { "7": {} }, pending_spent_utxos: { "7": 0 }, tx_logs };
  const openSidebar = mock(async () => {});
  const openedWallets = { actionLogOpened: { openSidebar }, wallets: [
    { primary_address: wallet, wallet_route: "main/no_domain/single/0", cache, tx_logs, transactions: [] },
  ] } as unknown as NonNullable<ReturnType<typeof init.actionLogWalletsOpened>>;
  const rows = spyOn(init, "actionLogWallets").mockReturnValue(openedWallets.wallets);
  const openedState = spyOn(init, "actionLogWalletsOpened").mockReturnValue(openedWallets);
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    const child = (view: MiniHtmlString, id: string) => view.values.filter(isMiniHtml)
      .find((value) => value.stringLiterals.some((text) => text.includes('id="' + id + '"')))!;
    const button = child(child(actionLogTx({ wallet, index: "0" }), "txlog-actions"), "txlog-self-spend");
    const click = button.values[button.stringLiterals.findIndex((text) => text.endsWith("onclick="))];
    if (typeof click !== "function") throw new Error("missing Self Spend click handler");
    Reflect.apply(click, undefined, []);
    expect(openSidebar).toHaveBeenCalledWith({ metadata: { self_spend: { wallet, index: 0 } } });
    expect(opened).toEqual([]);
  } finally {
    rows.mockRestore();
    openedState.mockRestore();
    if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("visiting the current route does not reload the open page", async () => {
  for (const invocationId of [undefined, "call-1"]) {
    const url = actionLogPageUrl(invocationId, "wallet-a");
    tabs = [{ id: 1, url }];
    await openActionLogPage(invocationId, "wallet-b");
    expect(updated.at(-1)).toBeUndefined();
    expect(tabs[0]?.url).toBe(url);
    expect(opened).toEqual([]);
  }
});

test("closing and reopening the log uses the wallet selected at the new open", async () => {
  await toggleActionLogPage("wallet-a");
  expect(new URL(opened[0]!).searchParams.get("wallet")).toBe("wallet-a");
  await toggleActionLogPage("wallet-b");
  expect(tabs).toEqual([]);
  await toggleActionLogPage("wallet-b");
  expect(new URL(opened[1]!).searchParams.get("wallet")).toBe("wallet-b");
});


test("history details link a manual send to its TxLog", async () => {
  const route = await import("../wallet/sidebar/segments/walletRoute");
  const { historyPlate } = await import("../wallet/sidebar/segments/history");
  const row = { timestamp: 1, inputs_index: [], payments: [] };
  const selected = spyOn(route, "currentlySelectedWallet").mockReturnValue({ primary_address: "wallet-b", tx_logs: [row], prepending_txs: [], transactions: [{ tx_hash: "hash", amount: -1n, outputs: [], status: { status: "spendable" }, txlog: { ...row } }] } as any);
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  try {
    // the first click handler of the view that has the mark
    const handler = (view: MiniHtmlString, mark: string): (() => unknown) | undefined => {
      if (view.stringLiterals.some((text) => text.includes(mark)))
        return view.values[view.stringLiterals.findIndex((text) => text.endsWith("onclick="))] as () => unknown;
      for (const value of (view.values as unknown[]).flat(Infinity)) if (isMiniHtml(value)) { const found = handler(value, mark); if (found) return found; }
    };
    handler(historyPlate(), 'class="details"')!();
    expect(historyPlate().renderBackend()).toContain("txlog");
    // the second press on the history link closes the tab
    const link = handler(historyPlate(), "text-decoration: underline;")!;
    await link();
    expect(tabs.map((tab) => tab.url)).toEqual([`${base}?wallet=wallet-b#/tx/wallet-b/0`]);
    await link();
    expect(tabs).toEqual([]);
  } finally { selected.mockRestore(); if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window"); }
});

test("returning from a manual TxLog detail shows the transaction list", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx, actionLogList } = await import("../wallet/actionlog/page");
  const rows = spyOn(init, "actionLogWallets").mockReturnValue([{ primary_address: "payer", cache: { outputs: {}, tx_logs: [] }, transactions: [], tx_logs: [{ timestamp: 1, inputs_index: [], payments: [] }] }] as never);
  const doc = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    actionLogTx({ wallet: "payer", index: "0" });
    const page = actionLogList().renderBackend();
    expect(page).toContain('id="txlog-payer-0"');
    expect(page).not.toContain('class="log-block-height"');
  } finally { rows.mockRestore(); if (doc) Object.defineProperty(globalThis, "document", doc); else Reflect.deleteProperty(globalThis, "document"); }
});

test("a received transaction has details without creating a send log", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx } = await import("../wallet/actionlog/page");
  const hash = "a".repeat(64);
  const logs: unknown[] = [];
  const selected = spyOn(init, "actionLogWallets").mockReturnValue([{ primary_address: "receiver", cache: { outputs: {}, tx_logs: logs }, tx_logs: logs, transactions: [{ tx_hash: hash, amount: 1230000000000n, outputs: [{ block_timestamp: 1800000000, block_height: 25, payment_id: "7", subaddress_index: 0 }], status: { status: "spendable" } }] }] as never);
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null } });
  try {
    const page = actionLogTx({ wallet: "receiver", index: hash }).renderBackend();
    expect(page).toContain(hash);
    expect(page).toContain("1.23 XMR");
    expect(page).toContain("25");
    expect(page).not.toContain("no send");
    expect(page).not.toContain('id="txlog-rebroadcast"');
    expect(logs).toEqual([]);
  } finally { selected.mockRestore(); if (before) Object.defineProperty(globalThis, "document", before); else Reflect.deleteProperty(globalThis, "document"); }
});

test("a txlog press on another transaction, or without toggle, keeps the tab", async () => {
  const { openActionLogTx } = await import("../wallet/actionlog/open");
  await openActionLogTx("wallet-b", 1, true);
  await openActionLogTx("wallet-b", 2, true);
  expect(tabs).toHaveLength(1);
  expect(tabs[0]?.url).toContain("#/tx/wallet-b/2");
  // the coin control txlog buttons only open and focus the tab
  await openActionLogTx("wallet-b", 2);
  expect(tabs).toHaveLength(1);
});

test("the transaction list keeps blockchain order when block times disagree", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx, actionLogList } = await import("../wallet/actionlog/page");
  const transaction = (hash: string, height: number, time: number) => ({ tx_hash: hash, amount: 1000000000000n, outputs: [{ block_height: height, block_timestamp: time }], status: { status: "prepending" } });
  const logs = [{ timestamp: 9999999, height: 999, inputs_index: [], payments: [], error: "timeout" }];
  const selected = spyOn(init, "actionLogWallets").mockReturnValue([{ primary_address: "ordered", cache: { outputs: {}, tx_logs: logs }, tx_logs: logs, transactions: [transaction("older-receipt", 10, 9000), transaction("newer-receipt", 30, 1000)] }] as never);
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    actionLogTx({ wallet: "ordered", index: "older-receipt" });
    const page = actionLogList().renderBackend();
    expect(page).toContain("newer-receipt");
    expect(page).toContain("older-receipt");
    expect(page.indexOf("txlog-ordered-0")).toBeLessThan(page.indexOf("newer-receipt"));
    expect(page.indexOf("newer-receipt")).toBeLessThan(page.indexOf("older-receipt"));
    expect(logs).toHaveLength(1);
  } finally { selected.mockRestore(); if (original) Object.defineProperty(globalThis, "document", original); else Reflect.deleteProperty(globalThis, "document"); }
});


test("the transaction list keeps History pending and mined order when failed sends are added", async () => {
  const init = await import("../wallet/actionlog/init");
  const route = await import("../wallet/sidebar/segments/walletRoute");
  const { historyPlate } = await import("../wallet/sidebar/segments/history");
  const { actionLogTx, actionLogList } = await import("../wallet/actionlog/page");
  const logs = [
    { timestamp: 37000, height: 999, inputs_index: ["1"], payments: [], error: "timeout", signed_tx: "failed" },
    { timestamp: 10000, height: 20, inputs_index: ["1"], payments: [], broadcast_accepted: true, signed_tx: "self" },
    { timestamp: 20000, height: 20, inputs_index: ["2"], payments: [], broadcast_accepted: true, signed_tx: "sent" },
    { timestamp: 1, height: 0, inputs_index: ["3"], payments: [], broadcast_accepted: true, signed_tx: "pending" },
  ];
  const selfInput = { spent_block_height: 40, spent_in_tx_hash: "self-hash" };
  const sentInput = { spent_block_height: 35, spent_in_tx_hash: "sent-hash" };
  const transactions = [
    { tx_hash: "sent-hash", amount: -1n, inputs: [sentInput], outputs: [{ block_height: 35, block_timestamp: 35 }], status: { status: "pending", unlock_height: 45 }, txlog: { ...logs[2] } },
    { tx_hash: "self-hash", amount: -1n, inputs: [selfInput], outputs: [{ block_height: 40, block_timestamp: 40 }], status: { status: "pending" }, txlog: { ...logs[1] } },
    { tx_hash: "new-receipt", amount: 1n, inputs: [], outputs: [{ block_height: 45, block_timestamp: 45 }], status: { status: "spendable" } },
  ];
  const wallet = { primary_address: "ordered", cache: { outputs: { "1": selfInput, "2": sentInput }, tx_logs: logs }, tx_logs: logs, transactions,
    prepending_txs: [{ txlog: logs[3], amount: -1n, inputs: [{ index_on_blockchain: 3 }] }] };
  const selected = spyOn(init, "actionLogWallets").mockReturnValue([wallet] as never);
  const historyWallet = spyOn(route, "currentlySelectedWallet").mockReturnValue(wallet as never);
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    const history = [...historyPlate().renderBackend().matchAll(/class="details" id="([^"]+)"/g)].map((match) => match[1]);
    expect(history).toEqual(["inputId0-3", "new-receipt", "self-hash", "sent-hash"]);
    actionLogTx({ wallet: "ordered", index: "new-receipt" });
    const page = actionLogList().renderBackend();
    const ids = [...page.matchAll(/id="((?:transaction|txlog)-ordered-[^"]+)"/g)].map((match) => match[1]);
    expect([...page.matchAll(/class="log-block-height">(\d+)</g)].map((match) => match[1])).toEqual(["0", "45", "40", "999", "35"]);
    expect(ids).toEqual([
      "txlog-ordered-3", "transaction-ordered-new-receipt", "txlog-ordered-1",
      "txlog-ordered-0", "txlog-ordered-2",
    ]);
    // a card shows its height one time, in the corner
    expect(page.includes("height:")).toBe(false);
  } finally {
    selected.mockRestore(); historyWallet.mockRestore();
    if (original) Object.defineProperty(globalThis, "document", original); else Reflect.deleteProperty(globalThis, "document");
  }
});

test("the all wallets list shows the unmined sends of all wallets newest first", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx, actionLogList } = await import("../wallet/actionlog/page");
  const wallet = (primary_address: string, timestamp: number) => {
    const logs = [{ timestamp, height: 20, inputs_index: [], payments: [], broadcast_accepted: true, signed_tx: primary_address }];
    return { primary_address, cache: { outputs: {}, tx_logs: logs }, tx_logs: logs, transactions: [], prepending_txs: [{ txlog: logs[0], amount: -1n, inputs: [] }] };
  };
  // the wallet list order is not the time order
  const selected = spyOn(init, "actionLogWallets").mockReturnValue([wallet("older", 1000), wallet("newer", 2000)] as never);
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    actionLogTx({ wallet: "older", index: "0" });
    const page = actionLogList().renderBackend();
    expect([...page.matchAll(/id="(txlog-[^"]+)"/g)].map((match) => match[1])).toEqual(["txlog-newer-0", "txlog-older-0"]);
  } finally { selected.mockRestore(); if (original) Object.defineProperty(globalThis, "document", original); else Reflect.deleteProperty(globalThis, "document"); }
});

test("the transaction details show the block height corner like the list cards", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx } = await import("../wallet/actionlog/page");
  const logs = [{ timestamp: 1, height: 20, inputs_index: [], payments: [], broadcast_accepted: true, signed_tx: "sent" }];
  const receipt = { tx_hash: "receipt", amount: 1n, inputs: [], outputs: [{ block_height: 45, block_timestamp: 45 }], status: { status: "spendable" } };
  const sent = { tx_hash: "sent-hash", amount: -1n, inputs: [], outputs: [{ block_height: 35, block_timestamp: 35 }], status: { status: "pending" }, txlog: { ...logs[0] } };
  const wallets = (transactions: unknown[]) => [{ primary_address: "corner", cache: { outputs: {}, tx_logs: logs }, tx_logs: logs, transactions }] as never;
  const selected = spyOn(init, "actionLogWallets").mockReturnValue(wallets([receipt]));
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null } });
  try {
    // the corner is the last element of the detail card, as in a list card
    const card = (index: string) => actionLogTx({ wallet: "corner", index }).values.filter(isMiniHtml)
      .find((value) => value.stringLiterals.some((text) => text.includes('class="log-info"')))?.renderBackend();
    expect(card("receipt")).toEndWith('<div class="log-block-height">45</div></div>');
    expect(card("0")).toEndWith('<div class="log-block-height">20</div></div>');
    selected.mockReturnValue(wallets([sent, receipt]));
    expect(card("0")).toEndWith('<div class="log-block-height">35</div></div>');
    expect(card("0")).toMatch(/recorded send height<\/div>\s*<div class="log-info-value">20</);
  } finally { selected.mockRestore(); if (original) Object.defineProperty(globalThis, "document", original); else Reflect.deleteProperty(globalThis, "document"); }
});
