import { html } from "@spirobel/mininext";
import {
  generateSeedphrase,
  getWalletSecret,
  validateSeedphrase,
  WALLET_DEFAULT_ROUTE,
  walletRouteToString,
} from "@spirobel/seedphrase";
import { actionButton, tactileSwitch } from "../ui/buttons";
import { middleUpper, rightUpper, tactileContentPlate } from "../ui/content";
import { textInput } from "../ui/input";
import {
  atomicWrite,
  writeEnvLineToDotEnvRefresh,
  writeWalletSecretsToDotEnv,
  writeWalletToScanSettings,
} from "@spirobel/monero-wallet-api/unpacked";
import { router } from "../router";

import { navigateToFirstWallet } from "./walletRoute";
import { initWallets } from "../init";

let seedphrase: string[] = []; //generateSeedphrase().split(" ");
export function onboarding() {
  return html`<div class="main">
    <style>
      .main {
        display: flex;
        flex-direction: column;
        height: 100%;
        padding: 8px;
        gap: 11px;
      }
      #importWallet {
        box-shadow:
          inset 0 4px 12px rgba(0, 0, 0, 0.45),
          0 5px 8px rgba(0, 0, 0, 0.4);
        margin-top: 4px;
        font-size: 14px;
        margin-bottom: 12px;
        cursor: pointer;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-radius: 4px;
        padding: 2px 4px;
      }
      #importWallet:hover {
        color: white;
      }
    </style>
    ${onboardingUpper()} ${onboardingTopMenu()} ${recoveryPlate()}
    ${seedoffsetPassphraseInput()} ${onboardingBottomMenu()}
  </div>`;
}

function onboardingUpper() {
  const seedwords = seedphrase.map((word, i) => {
    return html`<div class="seed-phrase" id="word${i + 1}">${word}</div>`;
  });
  const seedwordList = html`<div class="seedphrase-container">${seedwords}</div>`;
  return html`<div class="upper">
    <style>
      .upper {
        height: 199px;
        background: linear-gradient(145deg, #444 0%, #2a2a2a 100%);
        border-radius: 12px;
        border: 4px solid #666;
        box-shadow:
          inset 0 4px 12px rgba(0, 0, 0, 0.6),
          0 15px 25px rgba(0, 0, 0, 0.4);
        display: grid;
        grid-template-areas:
          "seedphrase seedphrase seedphrase seedphrase"
          "seedphrase seedphrase seedphrase seedphrase"
          "seedphrase seedphrase seedphrase seedphrase"
          "divider divider divider divider"
          "passphrase passphrase passphrase passphrase";
        grid-template-columns: repeat(4, 1fr);
        grid-template-rows: repeat(5, 20px);
        box-sizing: border-box;
        gap: 14px;
        padding: 17px;
      }
      .seedphrase-container {
        grid-area: seedphrase;
        display: grid;
        grid-template-columns: subgrid;
        grid-auto-rows: 20px;
        gap: inherit;
        align-content: start;
      }
      .seed-phrase {
        font-size: 14px;
        font-weight: bold;
        color: #bbb;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
      }
      .divider {
        margin-top: 10px;
        grid-area: divider;
        height: 4px;
        background: #666;
        border-radius: 12px;
        box-shadow: 0 0 12px rgba(0, 0, 0, 0.6);
      }
      .passphrase {
        grid-area: passphrase;
        font-size: 14px;
        font-weight: bold;
        color: #bbb;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
      }
      .divider::before {
        content: "seedphrase";
        margin-top: -14px;
        float: right;
        font-size: 10px;
        color: #888;
        font-weight: normal;
        user-select: none;
        pointer-events: none;
        white-space: nowrap;
      }

      .divider::after {
        content: "seedoffset passphrase";
        margin-top: 7px;
        float: right;
        font-size: 10px;
        color: #888;
        font-weight: normal;
        user-select: none;
        pointer-events: none;
        white-space: nowrap;
      }
    </style>

    ${seedwordList}

    <div class="divider"></div>
    ${displayPassphrase()}
  </div>`;
}
function displayPassphrase() {
  return html`<div class="passphrase">${String(seedOffsetInputValue)}</div>`;
}
function generateSeedphraseCB() {
  seedphrase = generateSeedphrase().split(" ");
  closeRecoveryPlate();
}
let recoverPlateOpened = false;
function closeRecoveryPlate() {
  recoverPlateOpened = false;
}
function recoverWalletCB() {
  recoverPlateOpened = !recoverPlateOpened;
}
let recoveryMessage = html`<div class="recovery-message"></div>`;
let recoverySeedphraseValue = "";
function updateRecoverySeedphraseCB(event: Event) {
  recoverySeedphraseValue = (event.target as HTMLInputElement).value;
  const typed = recoverySeedphraseValue.trim();
  if (validateSeedphrase(typed)) {
    recoveryMessage = html`<div class="recovery-message">
      <span>seedphrase is valid</span>
    </div>`;
    seedphrase = typed.split(" ");
  } else if (recoverySeedphraseValue.length === 0) {
    seedphrase = [];
    recoveryMessage = html`<div class="recovery-message"></div>`;
  } else {
    seedphrase = [];
    recoveryMessage = html`<div class="recovery-message-error">
      <span>recovery seedphrase is not valid</span>
    </div>`;
  }
}

export async function importWalletFileCB() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  input.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    let data: any;
    try { data = JSON.parse(await file.text()); }
    catch { alert("Invalid wallet file: not valid JSON."); return; }
    if (!Array.isArray(data?.files) || !data.files.every((f: any) => f?.filename && typeof f.content === "string")) {
      alert("Invalid wallet file: missing or corrupted files list.");
      return;
    }
    const settings = data.files.find((f: any) => f.filename === "ScanSettings.json");
    if (settings) {
      try {
        const parsed = JSON.parse(settings.content);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      } catch {
        alert("Invalid wallet file: corrupted ScanSettings.json.");
        return;
      }
    }
    if (data.actionlog !== undefined && (!Array.isArray(data.actionlog) || !data.actionlog.every((c: any) =>
      c && typeof c.invocationId === "string" && typeof c.lastType === "string" && Array.isArray(c.events) &&
      c.events.length > 0 && c.events.every((ev: any) => ev?.invocationId === c.invocationId && typeof ev.type === "string" && typeof ev.toolId === "string")))) {
      alert("Invalid wallet file: corrupted action log.");
      return;
    }
    try {
      for (const f of data.files) await atomicWrite(f.filename, f.content);
      await initWallets();
      // an export of an older wallet has no action log.
      await window.wallets!.actionLogOpened.restore(data.actionlog ?? []);
      await window.wallets!.buildWallets();
      navigateToFirstWallet();
      location.reload();
    } catch (err) {
      alert(`Wallet import failed: ${err instanceof Error ? err.message : "unknown error"}`);
    }
  });
  input.click();
}

function recoveryPlate() {
  return html` <div style="height:233px">
    ${recoverPlateOpened
      ? tactileContentPlate(
          html`<div style="padding: 8px">
            <div class="seedphraserecover">
              <style>
                .seedphraserecover {
                  height: 88px;
                }
                .recovery-message {
                  color: #4ade80;
                  margin-left: 7px;
                  margin-top: 4px;
                }
                .recovery-message-error {
                  color: #ff4444;
                  margin-left: 7px;
                  margin-top: 4px;
                }
              </style>
              <div style="margin-top: 12px;">recover by seedphrase</div>

              ${textInput(
                "recoverySeedphrase",
                "Enter Seedphrase to recover",
                recoverySeedphraseValue,
                updateRecoverySeedphraseCB,
              )}
              ${recoveryMessage}
            </div>
            <div style="margin-bottom: 19px;">
              recover by wallet file import
            </div>

            <div style="">
              <span id="importWallet" onclick=${importWalletFileCB}>IMPORT WALLETFILE</span>
            </div>
          </div>`,
          rightUpper,
          undefined,
          "182px",
          "recover-plate",
          "recover-plate",
        )
      : ""}
  </div>`;
}
function onboardingTopMenu() {
  const generateButton = actionButton(
    "generate",
    "GENERATE SEEDPHRASE",
    true,
    generateSeedphraseCB,
  );
  const recoverWallet = tactileSwitch(
    "recover",
    "RECOVER",
    recoverWalletCB,
    recoverPlateOpened,
  );
  return html`<div class="top-menu">
    ${generateButton} ${recoverWallet}

    <style>
      .top-menu {
        display: grid;
        grid-template-columns: 200px 130px;
        justify-content: start;
        gap: 8px;
        margin-left: 8px;
      }
    </style>
  </div> `;
}
let seedOffsetInputValue: string = "";

export function encodePassphrase(passphrase: string): string {
  const bytes = new TextEncoder().encode(passphrase);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodePassphrase(encoded: string): string {
  const bin = atob(encoded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export async function loadPassphrase(): Promise<string | undefined> {
  if (Bun.env["PASSPHRASE_B64"] !== undefined) {
    return decodePassphrase(Bun.env["PASSPHRASE_B64"]);
  }
  const legacy = Bun.env["PASSPHRASE"];
  if (legacy === undefined) return undefined;
  await writeEnvLineToDotEnvRefresh("PASSPHRASE_B64", encodePassphrase(legacy));
  return legacy;
}

function updateSeedoffsetPassphraseCB(event: Event) {
  seedOffsetInputValue = (event.target as HTMLInputElement).value;
}
function seedoffsetPassphraseInput() {
  return tactileContentPlate(
    html`<div style="padding: 8px">
      <span> seedoffset passphrase</span>
      ${textInput(
        "seedoffsetPassphrase",
        "Enter Seedoffset Passphrase",
        seedOffsetInputValue,
        updateSeedoffsetPassphraseCB,
      )}
    </div>`,
    middleUpper,
    "top",
    "100px",
  );
}
function resetCB() {
  seedphrase = [];
  seedOffsetInputValue = "";
  recoverySeedphraseValue = "";
  recoveryMessage = html`<div class="recovery-message"></div>`;
}
function finishPossible() {
  return seedphrase.length > 0;
}
function onboardingBottomMenu() {
  const setupWallet = actionButton(
    "finish-setup",
    "FINISH SETUP",
    finishPossible(),
    finishCB,
  );
  const resetSetup = tactileSwitch("reset", "RESET", resetCB);
  return html`<div class="bottom-menu">
    ${setupWallet} ${resetSetup}
    <style>
      .bottom-menu {
        display: grid;
        grid-template-columns: 200px 130px;
        justify-content: start;
        gap: 8px;
        margin-left: 8px;
      }
    </style>
  </div>`;
}

async function finishCB() {
  if (!finishPossible()) return;
  const trimmedSeedphrase = seedphrase.join(" ").trim();
  const trimmedPassphrase = seedOffsetInputValue.trim();
  await writeEnvLineToDotEnvRefresh("SEEDPHRASE", trimmedSeedphrase);
  await writeEnvLineToDotEnvRefresh("PASSPHRASE_B64", encodePassphrase(trimmedPassphrase));
  const spendkeySecretSeed = getWalletSecret({
    route: WALLET_DEFAULT_ROUTE,
    seedphrase: trimmedSeedphrase,
    password: trimmedPassphrase,
    coin_name: "monero",
    key_type: "spend",
  });

  let primary_address = await writeWalletSecretsToDotEnv(spendkeySecretSeed);
  await writeWalletToScanSettings({
    primary_address,
    wallet_route: walletRouteToString(WALLET_DEFAULT_ROUTE),
    logs: "off",
    // a new wallet starts on a public node. not the local default.
    node_url: "https://node3.monerodevs.org:18089",
  });
  await initWallets();
  await window.wallets!.buildWallets();
  router.navigate(walletRouteToString(WALLET_DEFAULT_ROUTE));
  location.reload();
}
