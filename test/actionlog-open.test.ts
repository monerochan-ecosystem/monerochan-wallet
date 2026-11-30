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
    { primary_address: wallet, wallet_route: "main/no_domain/single/0", cache, tx_logs },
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
    const visit = (view: MiniHtmlString): MiniHtmlString | undefined => {
      if (view.stringLiterals.some((text) => text.includes('class="details"'))) return view;
      for (const value of (view.values as unknown[]).flat(Infinity)) if (isMiniHtml(value)) { const found = visit(value); if (found) return found; }
    };
    const details = visit(historyPlate())!;
    const click = details.values[details.stringLiterals.findIndex((text) => text.endsWith("onclick="))];
    if (typeof click !== "function") throw Error("missing history details handler");
    (click as () => void)();
    expect(historyPlate().renderBackend()).toContain("txlog");
  } finally { selected.mockRestore(); if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window"); }
});

test("returning from a manual TxLog detail shows the transaction list", async () => {
  const init = await import("../wallet/actionlog/init");
  const { actionLogTx, actionLogList } = await import("../wallet/actionlog/page");
  const rows = spyOn(init, "actionLogWallets").mockReturnValue([{ primary_address: "payer", cache: { outputs: {}, tx_logs: [] }, tx_logs: [{ timestamp: 1, inputs_index: [], payments: [] }] }] as never);
  const doc = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { onkeydown: null, getElementById: () => null } });
  try {
    actionLogTx({ wallet: "payer", index: "0" });
    expect(actionLogList().renderBackend()).toContain('id="txlog-payer-0"');
  } finally { rows.mockRestore(); if (doc) Object.defineProperty(globalThis, "document", doc); else Reflect.deleteProperty(globalThis, "document"); }
});
