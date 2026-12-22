import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { cdp, ensureSidePanel, setDebugPort, targetByUrl } from "./cdp";
import { reviveSidebar } from "./setup";
// browser test: EXPORT WALLETS puts the action log into wallets.json. then a second Brave with
// an empty profile imports the file through the import button: the same wallets come back, and
// the ended calls of the action log with all their events. open requests stay out.
// the second Brave starts here directly. test/brave.sh would close every other Brave.
// needs the running test Brave with a wallet and a non-empty action log (any tool test makes one).
// usage: SKIP_BRAVE=1 bun test/browser-export-import.ts
const directory = resolve("testdata/export-import");
await rm(directory, { recursive: true, force: true });
await mkdir(directory, { recursive: true });
await reviveSidebar();
const { ws, send } = await cdp();
let code = 1;
let fresh: ReturnType<typeof Bun.spawn> | null = null;
try {
  const panel = (await send("Target.attachToTarget", { targetId: (await targetByUrl("sidebar.html")).id, flatten: true })).sessionId;
  async function evaluate(expression: string): Promise<any> {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, panel);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async function waitFor(expression: string) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await Bun.sleep(100);
    }
    throw new Error("timeout: " + expression);
  }
  // a real mouse click, so the handler gets a user gesture for the download.
  async function click(id: string) {
    await waitFor(`!!document.getElementById(${JSON.stringify(id)})`);
    const point = await evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      el.scrollIntoView({ block: "center" });
      const b = el.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, panel);
    }
  }
  await waitFor("!!window.wallets?.wallets?.length");
  if ((await evaluate("window.activeWalletPlate")) !== "connection") await click("connection");
  if (!(await evaluate(`!!document.getElementById("exportWallet")`))) await click("openDevSettingsButton");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: directory });
  await click("exportWallet");
  // the file can exist before chrome has written all of it. wait until it parses.
  const file = Bun.file(resolve(directory, "wallets.json"));
  let backup: any = null;
  for (let i = 0; i < 100 && !backup; i++) {
    backup = await file.text().then((text) => JSON.parse(text), () => null).catch(() => null);
    if (!backup) await Bun.sleep(100);
  }
  if (!backup) throw new Error("no complete wallets.json in " + directory);
  const ids: string[] = await evaluate("window.wallets.actionLogOpened.invocations().map((call) => call.invocationId).sort()");
  const exported: string[] = (backup.actionlog ?? []).map((call: { invocationId: string }) => call.invocationId).sort();
  const failures = [
    !backup.files?.length && "no files",
    !exported.length && "empty actionlog",
    JSON.stringify(exported) !== JSON.stringify(ids) && "actionlog ids are not the ids of invocations()",
    backup.actionlog?.some((call: { events?: unknown[] }) => !call.events?.length) && "a call without events",
  ].filter(Boolean);
  console.log(failures.length
    ? `FAIL ${failures.join(", ")}`
    : `PASS wallets.json has the action log: ${exported.length} calls with events, the same ids as invocations()`);

  // import the file into a second Brave with an empty profile.
  const wallets: string[] = await evaluate("window.wallets.wallets.map((w) => w.primary_address).sort()");
  // dismiss, execute_result and aborted end a call.
  const isEnded = (call: { lastType: string }) => ["dismiss", "execute_result", "aborted"].includes(call.lastType);
  const ended = backup.actionlog.filter(isEnded);
  const open = backup.actionlog.filter((call: { lastType: string }) => !isEnded(call));
  const port = Number(process.env.FRESH_BRAVE_PORT) || 9334;
  const extension = resolve("dist/chrome");
  fresh = Bun.spawn(["/opt/brave.com/brave/brave", `--user-data-dir=${resolve(directory, "fresh-profile")}`,
    `--remote-debugging-port=${port}`, `--remote-allow-origins=http://127.0.0.1:${port}`,
    "--disable-features=DisableLoadExtensionCommandLineSwitch", "--enable-unsafe-extension-debugging",
    `--load-extension=${extension}`, `--disable-extensions-except=${extension}`, "--no-first-run",
    "--no-default-browser-check", "--ozone-platform=x11", "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding"], { stdout: Bun.file(resolve(directory, "fresh-brave.log")), stderr: "pipe" });
  setDebugPort(port);
  for (let i = 0; i < 100; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []) as { url?: string }[];
    if (list.some((t) => (t.url || "").startsWith("chrome-extension://"))) break;
    await Bun.sleep(200);
  }
  let chooser: { sessionId: string; backendNodeId: number } | null = null;
  const second = await cdp((msg) => {
    if (msg.method === "Page.fileChooserOpened" && msg.sessionId && msg.params?.backendNodeId) {
      chooser = { sessionId: msg.sessionId, backendNodeId: msg.params.backendNodeId };
    }
  });
  await ensureSidePanel(second.send);
  const freshPanel = (await second.send("Target.attachToTarget", { targetId: (await targetByUrl("sidebar.html")).id, flatten: true })).sessionId;
  const read = async (expression: string): Promise<any> =>
    (await second.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, freshPanel)).result?.value;
  const until = async (expression: string, ms = 30000) => {
    for (const start = Date.now(); Date.now() - start < ms; await Bun.sleep(200)) if (await read(expression)) return;
    throw new Error("timeout in the fresh profile: " + expression);
  };
  const press = async (id: string) => {
    await until(`!!document.getElementById(${JSON.stringify(id)})`);
    const point = await read(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await second.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, freshPanel);
    }
  };
  await until(`document.body?.innerText.includes("GENERATE SEEDPHRASE")`);
  await press("recover");
  await second.send("Page.enable", {}, freshPanel);
  await second.send("Page.setInterceptFileChooserDialog", { enabled: true }, freshPanel);
  // the import reloads the page when it has replayed the last call. this mark goes with that reload.
  await read("window.importPending = true");
  const importStart = Date.now();
  await press("importWallet");
  for (let i = 0; i < 100 && !chooser; i++) await Bun.sleep(100);
  if (!chooser) throw new Error("file chooser did not open");
  const picked = chooser as { sessionId: string; backendNodeId: number };
  await second.send("DOM.setFileInputFiles", { files: [file.name!], backendNodeId: picked.backendNodeId }, picked.sessionId);
  await until(`!window.importPending && window.wallets?.wallets?.length === ${wallets.length}`, 300000);
  console.log(`import took ${Math.round((Date.now() - importStart) / 1000)} s`);
  const restored: { invocationId: string; events: unknown[] }[] = await read(
    "window.wallets.actionLogOpened.invocations().map((call) => ({ invocationId: call.invocationId, events: call.events }))");
  const restoredWallets: string[] = await read("window.wallets.wallets.map((w) => w.primary_address).sort()");
  const byId = new Map(restored.map((call) => [call.invocationId, call]));
  failures.push(...[
    JSON.stringify(restoredWallets) !== JSON.stringify(wallets) && "the imported wallets are not the exported wallets",
    restored.length !== ended.length && `${restored.length} calls restored, ${ended.length} ended calls in the file`,
    ended.some((call: { invocationId: string; events: unknown[] }) => byId.get(call.invocationId)?.events.length !== call.events.length) && "an ended call lost events",
    open.some((call: { invocationId: string }) => byId.has(call.invocationId)) && "an open request came back",
  ].filter(Boolean));
  await Bun.write(resolve(directory, "result.json"), JSON.stringify({ ids, exported, wallets, restoredWallets,
    ended: ended.length, open: open.length, restored: restored.length, failures }, null, 2));
  console.log(failures.length
    ? `FAIL ${failures.join(", ")}`
    : `PASS import into an empty profile: ${wallets.length} wallets, ${restored.length} ended calls with all events, ${open.length} open requests left out`);
  second.ws.close();
  code = failures.length ? 1 : 0;
} finally {
  await send("Browser.setDownloadBehavior", { behavior: "default" }).catch(() => {});
  ws.close();
  if (fresh) { fresh.kill("SIGTERM"); await fresh.exited; }
}
process.exit(code);
