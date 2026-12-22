import { expect, spyOn, test } from "bun:test";
import * as walletApi from "@spirobel/monero-wallet-api/unpacked";
import * as init from "../wallet/sidebar/init";
import * as walletRoute from "../wallet/sidebar/segments/walletRoute";
import { exportWallet } from "../wallet/sidebar/segments/developerSettings";
import { decodePassphrase, encodePassphrase, importWalletFileCB, loadPassphrase } from "../wallet/sidebar/segments/onboarding";

// the action log is an IndexedDB, not a file. wallets.json must carry it, and the import must write it back.
test("EXPORT WALLETS saves the action log next to fresh files immediately without waiting for fileObjects render", async () => {
  const calls = [
    { invocationId: "paid", toolId: "001", lastType: "execute_result", events: [
      { id: "p1", invocationId: "paid", type: "session_start" },
      { id: "p2", invocationId: "paid", type: "execute_result" },
    ] },
    { invocationId: "login", toolId: "003", lastType: "dismiss", events: [{ id: "l1", invocationId: "login", type: "dismiss" }] },
  ];
  const globals = ["window", "document"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let saved: Blob | undefined;
  let download = "";
  let revokedImmediately = false;
  const readDirSpy = spyOn(walletApi, "readDir").mockResolvedValue([".env", "ScanSettings.json"]);
  const fileSpy = spyOn(Bun, "file").mockImplementation((path: any) => {
    if (String(path) === ".env") return { text: async () => "SEEDPHRASE=test\nPASSPHRASE=a=b" } as any;
    if (String(path) === "ScanSettings.json") return { text: async () => '{"wallets":[]}' } as any;
    throw new Error(`unexpected Bun.file(${path})`);
  });
  const objectUrl = spyOn(URL, "createObjectURL").mockImplementation((blob: Blob) => {
    saved = blob;
    return "blob:backup";
  });
  const revokeSpy = spyOn(URL, "revokeObjectURL").mockImplementation(() => {
    revokedImmediately = true;
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { wallets: { actionLogOpened: { invocations: () => calls } } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    createElement: () => ({
      download: "",
      click() {
        download = this.download;
        expect(revokedImmediately).toBe(false);
      },
    }),
  } });
  try {
    await exportWallet();
    expect(download).toBe("wallets.json");
    const backup = JSON.parse(await saved!.text());
    // files stays as it was. an older wallet reads files and ignores the action log.
    expect(Object.keys(backup)).toEqual(["files", "actionlog"]);
    expect(backup.files).toEqual([
      { filename: ".env", content: "SEEDPHRASE=test\nPASSPHRASE=a=b" },
      { filename: "ScanSettings.json", content: '{"wallets":[]}' },
    ]);
    expect(backup.actionlog).toEqual(calls);
  } finally {
    readDirSpy.mockRestore();
    fileSpy.mockRestore();
    objectUrl.mockRestore();
    revokeSpy.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("the wallet import writes the files, restores the action log, rejects invalid backups, then builds the wallets", async () => {
  const calls = [{ invocationId: "paid", lastType: "execute_result", events: [{ id: "p1", invocationId: "paid", toolId: "001", type: "execute_result" }] }];
  const files = [{ filename: "ScanSettings.json", content: "{}" }];
  const globals = ["window", "document", "location", "alert"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const steps: unknown[] = [];
  const alerts: string[] = [];
  let change: ((e: Event) => Promise<void>) | undefined;
  const write = spyOn(walletApi, "atomicWrite").mockImplementation(async (filename) => {
    steps.push("write:" + filename);
    return 0;
  });
  // onboarding has no wallets yet. initWallets opens them with the action log.
  const open = spyOn(init, "initWallets").mockImplementation(async () => {
    steps.push("init");
    window.wallets = {
      buildWallets: async () => { steps.push("build"); },
      actionLogOpened: { restore: async (list: unknown) => { steps.push(list); } },
    } as never;
  });
  const navigate = spyOn(walletRoute, "navigateToFirstWallet").mockImplementation(() => { steps.push("navigate"); });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    createElement: () => ({ addEventListener: (_type: string, listener: typeof change) => { change = listener; }, click: () => {} }),
  } });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { reload: () => { steps.push("reload"); } } });
  Object.defineProperty(globalThis, "alert", { configurable: true, value: (msg: string) => { alerts.push(msg); } });
  const pickRaw = (raw: string) => change!({ target: { files: [{ text: async () => raw }] } } as unknown as Event);
  const pick = (backup: unknown) => pickRaw(JSON.stringify(backup));
  try {
    await importWalletFileCB();
    await pick({ files, actionlog: calls });
    expect(steps).toEqual(["write:ScanSettings.json", "init", calls, "build", "navigate", "reload"]);
    // an export of an older wallet has no action log.
    steps.length = 0;
    await pick({ files });
    expect(steps).toEqual(["write:ScanSettings.json", "init", [], "build", "navigate", "reload"]);
    // malformed JSON and invalid file entries alert and do not write anything
    steps.length = 0;
    alerts.length = 0;
    await pickRaw("{not-valid-json");
    await pick({ files: [{ filename: "", content: "bad" }] });
    await pick({ files: [{ filename: "ScanSettings.json", content: "{broken" }] });
    await pick({ files, actionlog: "not-an-array" });
    await pick({ files, actionlog: [{ invocationId: "x", lastType: "dismiss", events: [] }] });
    await pick({ files, actionlog: [{ invocationId: "x", lastType: "dismiss", events: [{ id: "e1", invocationId: "x", type: "dismiss" }] }] });
    expect(steps).toEqual([]);
    expect(alerts).toEqual([
      "Invalid wallet file: not valid JSON.",
      "Invalid wallet file: missing or corrupted files list.",
      "Invalid wallet file: corrupted ScanSettings.json.",
      "Invalid wallet file: corrupted action log.",
      "Invalid wallet file: corrupted action log.",
      "Invalid wallet file: corrupted action log.",
    ]);
  } finally {
    for (const spy of [write, open, navigate]) spy.mockRestore();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("passphrase encodes arbitrary UTF-8 via base64 and lazily migrates legacy plaintext", async () => {
  const savedB64 = Bun.env["PASSPHRASE_B64"];
  const savedPlain = Bun.env["PASSPHRASE"];
  const writes: [string, string][] = [];
  const writeSpy = spyOn(walletApi, "writeEnvLineToDotEnvRefresh").mockImplementation(async (k, v) => {
    writes.push([k, v]);
    Bun.env[k.trim()] = v.trim();
  });
  try {
    delete Bun.env["PASSPHRASE_B64"];
    delete Bun.env["PASSPHRASE"];
    expect(await loadPassphrase()).toBeUndefined();
    expect(writes).toEqual([]);

    for (const pw of ['my=pass#1$a"b`c\'d\\n🔥', ""]) {
      writes.length = 0;
      delete Bun.env["PASSPHRASE_B64"];
      Bun.env["PASSPHRASE"] = pw;
      const encoded = encodePassphrase(pw);
      expect(decodePassphrase(encoded)).toBe(pw);
      expect(await loadPassphrase()).toBe(pw);
      expect(writes).toEqual([["PASSPHRASE_B64", encoded]]);
      // second load reads PASSPHRASE_B64 directly without rewriting
      writes.length = 0;
      Bun.env["PASSPHRASE"] = "legacy-should-be-ignored";
      expect(await loadPassphrase()).toBe(pw);
      expect(writes).toEqual([]);
    }
  } finally {
    writeSpy.mockRestore();
    if (savedB64 === undefined) delete Bun.env["PASSPHRASE_B64"];
    else Bun.env["PASSPHRASE_B64"] = savedB64;
    if (savedPlain === undefined) delete Bun.env["PASSPHRASE"];
    else Bun.env["PASSPHRASE"] = savedPlain;
  }
});
