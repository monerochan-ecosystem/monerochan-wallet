import { expect, spyOn, test } from "bun:test";
import * as mininext from "@spirobel/mininext";
import * as walletApi from "@spirobel/monero-wallet-api/unpacked";
import {
  chooseSelectedWalletRoute,
  initSidebar,
  selectedWalletRouteStore,
  SelectedWalletRouteStore,
} from "../wallet/sidebar/init";
import * as coincontrol from "../wallet/sidebar/segments/coincontrol";
import * as input from "../wallet/sidebar/ui/input";
import { developerSettings } from "../wallet/sidebar/segments/developerSettings";
import { router } from "../wallet/sidebar/router";

// selection lives in ScanSettings.json through the existing lib file helpers
// inject read and write functions so these tests do not change wallet files
const first = "main/no_domain/single/0";
const second = "main/shop.example/single/1";
const wallets = [{ wallet_route: first }, { wallet_route: second }];

function selectionStore(initial = "") {
  let selected = initial;
  const writes: string[] = [];
  return {
    writes,
    read: async () => selected,
    write: async (route: string) => {
      selected = route;
      writes.push(route);
    },
  };
}

test("a saved route is restored instead of the first wallet", () => {
  expect(chooseSelectedWalletRoute(second, wallets)).toBe(second);
  expect(chooseSelectedWalletRoute("/" + second + "\n", wallets)).toBe(second);
});

test("missing, invalid, and removed routes fall back to the first current route", () => {
  for (const saved of ["", "not a route", "onboarding", "main/removed.example/single/3"]) {
    expect(chooseSelectedWalletRoute(saved, wallets)).toBe(first);
  }
  expect(chooseSelectedWalletRoute(second, [{ wallet_route: first }])).toBe(first);
});

test("fallback skips wallets without a valid route", () => {
  expect(chooseSelectedWalletRoute("", [{}, { wallet_route: "bad" }, ...wallets])).toBe(first);
  expect(chooseSelectedWalletRoute("", [])).toBe(first);
});

test("closing and reopening the store restores the last saved route", async () => {
  const store = selectionStore();
  const open = new SelectedWalletRouteStore(store.read, store.write);
  expect(await open.restore(wallets)).toBe(first);
  await open.save("/" + first, wallets);
  await open.save("/" + second, wallets);
  const reopened = new SelectedWalletRouteStore(store.read, store.write);
  expect(await reopened.restore(wallets)).toBe(second);
  expect(await store.read()).toBe(second);
});

test("restoring an existing route does not write it again", async () => {
  const store = selectionStore(second);
  const selected = new SelectedWalletRouteStore(store.read, store.write);
  expect(await selected.restore(wallets)).toBe(second);
  await selected.save("/" + second, wallets);
  await selected.save(second, wallets);
  expect(store.writes).toEqual([]);
});

test("route changes are written once, without a render-loop write", async () => {
  const store = selectionStore(first);
  const selected = new SelectedWalletRouteStore(store.read, store.write);
  await selected.restore(wallets);
  await Promise.all([
    selected.save(second, wallets),
    selected.save(second, wallets),
    selected.save(first, wallets),
  ]);
  expect(store.writes).toEqual([second, first]);
});

test("onboarding and routes that do not exist are not saved", async () => {
  const store = selectionStore(first);
  const selected = new SelectedWalletRouteStore(store.read, store.write);
  for (const route of ["/onboarding", "", "not a route", "main/removed.example/single/3"]) {
    await selected.save(route, wallets);
  }
  expect(store.writes).toEqual([]);
});

test("a settings read failure uses and saves the first current route", async () => {
  const writes: string[] = [];
  const selected = new SelectedWalletRouteStore(
    async () => { throw new Error("settings read failed"); },
    async (route) => { writes.push(route); },
  );
  const route = await selected.restore(wallets);
  expect(route).toBe(first);
  await selected.save(route, wallets);
  expect(writes).toEqual([first]);
});

test("a removed saved route is replaced by the fallback route", async () => {
  const store = selectionStore(second);
  const selected = new SelectedWalletRouteStore(store.read, store.write);
  const current = [{ wallet_route: first }];
  const route = await selected.restore(current);
  await selected.save(route, current);
  expect(await store.read()).toBe(first);
});

test("a failed write can be retried", async () => {
  let attempts = 0;
  const selected = new SelectedWalletRouteStore(async () => first, async () => {
    if (++attempts === 1) throw new Error("settings write failed");
  });
  await selected.restore(wallets);
  await expect(selected.save(second, wallets)).rejects.toThrow("settings write failed");
  await selected.save(second, wallets);
  expect(attempts).toBe(2);
});

async function withSidebarStartup(reply: () => Promise<unknown>, check: (state: {
  notify: () => Promise<void>;
  navigate: ReturnType<typeof spyOn<typeof router, "navigate">>;
  prepare: ReturnType<typeof spyOn<typeof coincontrol, "prepareSelfSpend">>;
  wallet: { primary_address: string; wallet_route: string };
  opened: ReturnType<typeof spyOn<typeof walletApi, "openWallets">>;
}) => Promise<void>) {
  const globals = ["browser", "window"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let receive: (message: unknown, sender: unknown, respond: (value: unknown) => void) => boolean;
  Object.defineProperty(globalThis, "browser", { configurable: true, value: {
    runtime: { sendMessage: reply, onMessage: { addListener: (listener: typeof receive) => { receive = listener; } } },
    windows: { getCurrent: async () => ({ id: 1 }) },
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  const actionLogOpened = await walletApi.ActionLogOpened.create({
    backendInstance: { invocations: async () => [] } as never,
    extensionMessageBus: "ui",
  });
  const wallet = { primary_address: "wallet-a", wallet_route: first };
  const opened = spyOn(walletApi, "openWallets").mockResolvedValue({ wallets: [wallet], actionLogOpened } as never);
  const env = spyOn(Bun, "file").mockReturnValue({ text: async () => "SEEDPHRASE=test fixture" } as never);
  const restore = spyOn(selectedWalletRouteStore, "restore").mockResolvedValue(first);
  const navigate = spyOn(router, "navigate").mockImplementation(() => {});
  const prepare = spyOn(coincontrol, "prepareSelfSpend").mockReturnValue(true);
  try {
    await check({ wallet, navigate, prepare, opened, notify: () => new Promise((resolve, reject) => {
      if (!receive({ kind: "sidebarMetadataChanged", payload: { windowId: 1 } }, {}, result => {
        if (result && typeof result === "object" && "error" in result) reject(new Error(String(result.error)));
        else resolve();
      })) reject(new Error("sidebar watcher was not installed"));
    }) });
  } finally {
    for (const spy of [opened, env, restore, navigate, prepare]) spy.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("cold sidebar startup keeps its watcher when the background starts later", async () => {
  let ready = false;
  await withSidebarStartup(async () => ready ? { ok: true, result: { self_spend: { wallet: "wallet-a", index: 2 } } } : undefined,
    async ({ notify, navigate, prepare, wallet }) => {
      await initSidebar();
      expect(navigate).toHaveBeenCalledWith(first);
      expect(prepare).not.toHaveBeenCalled();
      ready = true;
      await notify();
      expect(prepare).toHaveBeenCalledWith(wallet, 2);
      expect(window.activeWalletPlate).toBe("send");
      expect(navigate).toHaveBeenCalledTimes(2);
    });
});

test("sidebar startup reports metadata errors without blocking the wallet route", async () => {
  const report = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const error of ["sidebar request is from a different window", "no reply from the extension bus for worker.buildWallets"]) {
      report.mockClear();
      await withSidebarStartup(async () => ({ error }), async ({ navigate }) => {
        await initSidebar();
        // the lib tries once more after one second, then reports
        await Bun.sleep(1100);
        expect(navigate).toHaveBeenCalledWith(first);
        expect(report).toHaveBeenCalledTimes(1);
        expect(report.mock.calls[0]?.[0]).toEqual(new Error(error));
      });
    }
  } finally {
    report.mockRestore();
  }
});

test("sidebar startup does not wait for the initial metadata request", async () => {
  let finish!: (reply: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  await withSidebarStartup(() => pending, async ({ navigate, prepare, wallet }) => {
    const started = initSidebar();
    let returned = false;
    started.then(() => { returned = true; });
    try {
      await Bun.sleep(0);
      expect(returned).toBe(true);
      expect(navigate).toHaveBeenCalledWith(first);
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      finish({ ok: true, result: { self_spend: { wallet: "wallet-a", index: 2 } } });
      await started;
    }
    await Bun.sleep(0);
    expect(prepare).toHaveBeenCalledWith(wallet, 2);
    expect(window.activeWalletPlate).toBe("send");
  });
});

test("a local startup failure still renders the sidebar on a wallet route", async () => {
  await withSidebarStartup(async () => undefined, async ({ opened, navigate }) => {
    const failure = new Error("test settings could not be read");
    opened.mockRejectedValue(failure);
    const globals = ["document", "requestAnimationFrame"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => ({}) } });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } });
    Object.assign(window, { location: { hash: "#/" }, addEventListener: () => {} });
    const report = spyOn(console, "error").mockImplementation(() => {});
    const render = spyOn(mininext, "renderRoot").mockImplementation(() => {});
    const save = spyOn(selectedWalletRouteStore, "save").mockResolvedValue();
    try {
      await import("../wallet/sidebar/sidebar");
      expect(report).toHaveBeenCalledWith("sidebar start failed", failure);
      expect(navigate).toHaveBeenCalledWith("/" + first);
      expect(render).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalled();
    } finally {
      for (const spy of [report, render, save]) spy.mockRestore();
      for (const [key, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });
});

test("developer reset deletes files when wallets are absent, stopped, or a named element", async () => {
  const globals = ["window", "location"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const names = ["reset-fixture/ScanSettings.json", "reset-fixture/ConnectionStatus.json"];
  const operations: string[] = [];
  let handleInput: input.InputHandler | undefined;
  let now = 10_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const read = spyOn(walletApi, "readDir").mockResolvedValue(names);
  const file = spyOn(Bun, "file").mockImplementation(filename => {
    const name = String(filename);
    if (!names.includes(name)) throw new Error("unexpected reset fixture file: " + name);
    return {
      text: async () => "test fixture",
      delete: async () => { operations.push("delete:" + name); },
    } as never;
  });
  const textInput = input.textInput;
  const field = spyOn(input, "textInput").mockImplementation((id, placeholder, value, oninput) => {
    if (id === "wipeWallet") handleInput = oninput;
    return textInput(id, placeholder, value, oninput);
  });
  const navigate = spyOn(router, "navigate").mockImplementation((route: string) => { operations.push("navigate:" + route); });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { reload: () => { operations.push("reload"); } } });
  try {
    const stoppedWallet = { stopWorker: async () => { operations.push("stop"); throw new Error("background unavailable"); } };
    for (const wallets of [undefined, stoppedWallet, { id: "wallets" }]) {
      Object.defineProperty(globalThis, "window", { configurable: true, value: { wallets } });
      now += 2_000;
      operations.length = 0;
      developerSettings();
      await Bun.sleep(0);
      expect(read).toHaveBeenCalledWith("");
      expect(handleInput).toBeDefined();
      await handleInput!({ target: { value: "DELETE FILES" } } as unknown as Event);
      expect(operations).toEqual([]);
      await handleInput!({ target: { value: "DELETE ALL FILES" } } as unknown as Event);
      expect(operations).toEqual([
        ...(wallets === stoppedWallet ? ["stop"] : []),
        ...names.map(name => "delete:" + name),
        "navigate:/onboarding", "reload",
      ]);
    }
  } finally {
    read.mockResolvedValue([]);
    now += 2_000;
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    developerSettings();
    await Bun.sleep(0);
    for (const spy of [clock, read, file, field, navigate]) spy.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
