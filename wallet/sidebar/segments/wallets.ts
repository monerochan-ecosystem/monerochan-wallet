import {
  authorizeWallets,
  convertBigIntAmount,
  getToolUiByPermissions,
  truncateDecimalString,
  type InvocationState,
  writeWalletToScanSettings,
  writeWalletSecretsToDotEnv,
  writeScanSettingsFileDefaultLocation,
} from "@spirobel/monero-wallet-api/unpacked";
import { html, type MiniHtmlString } from "@spirobel/mininext";
import { router } from "../router";
import { rightLower, tactileContentPlate } from "../ui/content";
import { allWallets, currentlySelectedWallet, navigateToFirstWallet } from "./walletRoute";
import {
  getWalletSecret,
  walletRouteFromString,
  walletRouteToString,
  type WalletRoute,
} from "@spirobel/seedphrase";
import { initWallets } from "../init";
import { textInput, walletSelectStyles } from "../ui/input";
import { openActionLogPage, toggleActionLogPage } from "../../actionlog/open";
import { shareToolInfo } from "./toolInfo";
import { loadPassphrase } from "./onboarding";
let shareOpen: InvocationState | null = null;
let shareBusyId: string | null = null;
let executedShareId: string | null = null;
let executedShareDismissed = false;
let openAdvancedOptions = false;
let restoreRouteMessage: MiniHtmlString = html`<div></div>`;
let removeRouteMessage: MiniHtmlString = html`<div></div>`;
let removeRouteInput = "";
let restoreRouteInput = "";
function requestedShareWalletRoute(call: InvocationState): WalletRoute {
  return { identity: "main", domain: call.context_domain ?? "", wallet_type: "single", wallet_slot: String(call.wallet_slot ?? 0) };
}
function inputValue(event: Event) {
  return (event.target as HTMLInputElement).value;
}

function openWalletsAdvancedOptionsHandler() {
  openAdvancedOptions = !openAdvancedOptions;
  restoreRouteMessage = html`<div></div>`;
  removeRouteMessage = html`<div></div>`;
}

async function removeWalletRouteHandler() {
  removeRouteInput = removeRouteInput.trim();
  const res = walletRouteFromString(removeRouteInput);
  if (res.ok) {
    await writeScanSettingsFileDefaultLocation({
      async writeCallback(settings) {
        const toRemove = removeRouteInput;
        // Find matching wallet first so we can delete its files
        const matching = settings.wallets.find(
          (w) => w.wallet_route === toRemove,
        );
        if (matching) {
          await Bun.file(`${matching.primary_address}_cache.json`).delete();
          await Bun.file(`${matching.primary_address}_stats.json`).delete();
        }
        settings.wallets = settings.wallets.filter(
          (w) => w.wallet_route !== toRemove,
        );
      },
    });
    await initWallets();
    await window.wallets?.buildWallets();
    removeRouteInput = "";
    navigateToFirstWallet();
  } else {
    removeRouteMessage = html`<div class="options-message-negative">
      Invalid wallet route, ${res.error}
    </div>`;
    return;
  }
}

async function restoreWalletRouteHandler() {
  restoreRouteInput = restoreRouteInput.trim();
  const res = walletRouteFromString(restoreRouteInput);
  if (res.ok) {
    await addWalletFromRoute(res.route);
    restoreRouteInput = "";
    return;
  } else {
    restoreRouteMessage = html`<div class="options-message-negative">
      Invalid wallet route, ${res.error}
    </div>`;
    return;
  }
}

function openByPermission(permission: "authorize" | "share_view"): InvocationState | null {
  return window.wallets?.actionLogOpened
    ?.getActiveByPermissions([permission])
    .find((o) => o.lastType !== "accept" && o.lastType !== "execute_start") ?? null;
}

function authorizePlate() {
  const log = window.wallets?.actionLogOpened;
  const call = openByPermission("authorize");
  if (!log || !call) return "";
  const ui = getToolUiByPermissions(["authorize"]);
  const selected = currentlySelectedWallet();
  const eligible = authorizeWallets(allWallets(), call.context_domain ?? "");
  const selectedEligible = !!selected && eligible.includes(selected);
  const origin = call.context_href && URL.canParse(call.context_href)
    ? new URL(call.context_href).origin : "";
  const canSign = call.valid === "valid" && (call.lastType === "validate_result" || call.lastType === "execute_error") && selectedEligible;
  return html`<div class="tool-info authorize-plate">
    <span class="tool-label">${ui?.openTitle}</span>
    <div class="tool-row">
      <span class="tool-context">site:</span>
      <span class="tool-value">${origin}</span>
    </div>
    <label class="tool-wallet-choice"><span class="tool-context">primary address</span>
      <output class="tool-value">${selected?.primary_address}</output>
    </label>
    <label class="tool-wallet-choice"><span class="tool-context">wallet</span>
      <select class="wallet-select" onchange=${(event: Event) => { router.navigate(inputValue(event)); }}>
        ${allWallets().map((wallet) => html`<option value="${wallet.wallet_route}" selected=${wallet === selected} disabled=${!eligible.includes(wallet)}>${wallet.wallet_route}</option>`)}
      </select>
    </label>
    <div class="tool-hint">${call.valid === "invalid" ? "This sign-in link is invalid." : selectedEligible ? call.error : `This route cannot sign in here. Use a route for ${call.context_domain}, where you clicked the link.`}</div>
    <div class="tool-actions">
      <button id="authorizeWallet" class="tool-action" disabled=${!canSign} onclick=${() => log.execute(call.invocationId, { primary_address: selected?.primary_address })}>${ui?.acceptLabel}</button>
      <button class="tool-action" onclick=${() => log.dismiss(call.invocationId)}>${ui?.dismissLabel}</button>
    </div>
  </div>`;
}

export function walletsPlate() {
  shareOpen = openByPermission("share_view");
  if (shareOpen?.invocationId !== shareBusyId) shareBusyId = null;
  if (shareOpen?.lastType === "execute_error") shareBusyId = null;
  const shareUi = getToolUiByPermissions(["share_view"]);

  function shareWalletToolInfo(t?: InvocationState | null) {
    if (!t) return "";
    const acceptLabel = shareUi?.acceptLabel ?? "ACCEPT";
    const dismissLabel = shareUi?.dismissLabel ?? "DISMISS";
    const requestedRoute = walletRouteToString(requestedShareWalletRoute(t));
    const existing = allWallets().some(wallet => wallet.wallet_route === requestedRoute);
    return shareToolInfo(
      t,
      html`<div style="display: contents;">
        <label class="tool-wallet-choice"><span class="tool-context">requested wallet</span>
          <output id="shareWalletRoute" class="wallet-select">${existing ? "" : "Create "}${requestedRoute}</output>
        </label>
        <div class="tool-hint">${t.error || (t.valid === "invalid" ? "This share link is invalid." : `${!existing ? "Accept creates this route and shares its view key" : currentlySelectedWallet()?.wallet_route === requestedRoute ? "Accept shares this route's view key" : "A different wallet route is selected. Accept shares the requested route's view key"} with ${t.context_domain}.`)}</div>
        <div class="tool-actions">
          <button class="tool-action" id="acceptShareWallet" disabled=${t.valid !== "valid"} onclick=${acceptShareViewWalletTool}>${acceptLabel}</button>
          <button class="tool-action" id="dismissShareWallet" onclick=${dismissShareViewWalletTool}>${dismissLabel}</button>
        </div>
      </div>`,
    );
  }

  const hideBusy =
    shareBusyId &&
    shareOpen?.invocationId === shareBusyId &&
    shareOpen.lastType !== "execute_error";
  const toolInfoSnippet = shareWalletToolInfo(hideBusy ? null : shareOpen);

  const walletsList: () => MiniHtmlString = () => {
    const wl = allWallets().map((wallet) => {
      const colorclass =
        (wallet.amount || 0n) > 0 ? "wallet-route-amount-positive" : "wallet-route-amount-zero";
      const amount = convertBigIntAmount(wallet.amount || 0n);
      const amountTrun = truncateDecimalString(amount, 3);
      return html`<div class="wallet-route">
        <a class="wallet-route-link ${wallet.primary_address === currentlySelectedWallet()?.primary_address ? "selected-wallet-route" : ""}" href=${router.link(wallet.wallet_route || "")}>
          ${wallet.wallet_route || '""'}
        </a>
        <div class="wallet-route-amount ${colorclass}">${amountTrun}</div>
      </div>`;
    }) || [html`<div class="wallet-route-link">no wallets</div>`];
    return html`<div>${wl}</div>`;
  };

  return tactileContentPlate(
    html`<div>
      <style>
        .wallet-route-link {
          box-sizing: border-box;
          color: rgb(0, 0, 238);
          cursor: pointer;
          display: inline;
          font-family: sans-serif;
          font-size: 16px;
          font-weight: 700;
          place-self: flex-start;
        }
        .wallet-route-link.selected-wallet-route {
          color: white;
        }
        .wallet-route {
          display: grid;
          grid-template-columns: 200px 1fr;
          gap: 28px;
          place-items: baseline;
        }
        .wallet-route-amount {
          place-self: flex-end;
        }
        .wallet-route-amount-positive {
          color: #ff4444;
        }
        .wallet-route-amount-zero {
          color: white;
        }
        #openWalletsAdvancedOptionsButton {
          margin-top: 12px;
          text-decoration: underline;
          font-family: serif;
          font-size: 16px;
          margin-bottom: 12px;
          cursor: pointer;
          ${openAdvancedOptions ? "color: #551a8b;" : ""}
        }
        #openWalletsAdvancedOptionsButton:hover {
          ${openAdvancedOptions
          ? "color: rgba(255, 255, 255, 0.3)"
          : "color: white;"}
        }
        .dev-message-positive {
          color: #00ff00;
          font-size: 12px;
          margin-top: 4px;
        }
        .dev-message-negative {
          color: #ff0000;
          font-size: 12px;
          margin-top: 4px;
        }
        .wallet-options-input {
          margin-bottom: 8px;

        }

        .wallet-options-buttons {
          display: grid;
          grid-template-columns: 198px 78px;
          margin-top: 8px;
          margin-bottom: 12px;
        }
        .wallet-options-button {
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
        user-select: none;
        justify-self: end;
        }
        .wallet-options-button:hover {
          color: white;
        }
      </style>
      ${shareWalletToolStyles}
      ${walletSelectStyles}
      ${toolInfoSnippet}
      ${authorizePlate()}
      ${walletsList()}
      <div style="margin-top: 15px; user-select: none;">
        <span id="openWalletsAdvancedOptionsButton" onclick=${openWalletsAdvancedOptionsHandler}>advanced options</span>
      </div>
      <div id="walletsAdvancedOptions">
        ${openAdvancedOptions
          ? html`<div
              style="margin-left: 10px; margin-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.2); padding-top: 12px;"
            >
              <div
                style="font-size: 12px; color: rgba(255, 255, 255, 0.7); margin-bottom: 8px;"
              >
                Remove Wallet Route
              </div>
              <div class="wallet-options-input">
                ${textInput(
                  "removeWalletRoute",
                  "Enter wallet route to remove",
                  removeRouteInput,
                  (e) => {
                    removeRouteInput = inputValue(e);
                  },
                )}
              </div>
              <div class="wallet-options-buttons">
                ${removeRouteMessage}

                <span
                  class="wallet-options-button"
                  id="removeWalletRouteBtn"
                  onclick=${removeWalletRouteHandler}
                  >REMOVE</span
                >
              </div>

              <div
                style="font-size: 12px; color: rgba(255, 255, 255, 0.7); margin-bottom: 8px; margin-top: 12px;"
              >
                Restore Wallet Route
              </div>
              <div class="wallet-options-input">
                ${textInput(
                  "restoreWalletRoute",
                  "Enter wallet route to restore",
                  restoreRouteInput,
                  (e) => {
                    restoreRouteInput = inputValue(e);
                  },
                )}
                <div class="wallet-options-buttons">
                  <span>${restoreRouteMessage}</span>
                  <span
                    class="wallet-options-button restore"
                    id="restoreWalletRouteBtn"
                    onclick=${restoreWalletRouteHandler}
                    >RESTORE</span
                  >
                </div>
              </div>
            </div>`
          : ""}
      </div>
      <div class="share-log-row">
        <span
          class="tool-action share-log-btn"
          id="openActionLog"
          onclick=${() => toggleActionLogPage(currentlySelectedWallet()?.primary_address)}
        >actionlog</span>
        ${shareExecutedHint()}
      </div>
    </div>`,
    rightLower,
    "top",
    // floor 468 so tiny sidebars dont collapse. grow with window when taller.
    "max(468px, calc(100vh - 400px))",
  );
}

function shareExecutedHint() {
  if (!executedShareId || executedShareDismissed) return "";
  const visitId = executedShareId;
  return html`<div class="share-executed">
    tool call executed
    <span
      class="tool-action"
      id="visitShareExecuted"
      onclick=${() => void openActionLogPage(visitId, currentlySelectedWallet()?.primary_address)}
      >visit</span
    >
    <span
      class="tool-action"
      id="dismissShareExecuted"
      onclick=${() => {
        executedShareDismissed = true;
      }}
      >dismiss</span
    >
  </div>`;
}
function formatTime(timestamp: number | string) {
  const date = new Date(
    typeof timestamp === "string" ? Date.parse(timestamp) || Date.now() : timestamp,
  );
  return date.toLocaleString(undefined, {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

async function dismissShareViewWalletTool() {
  if (shareOpen?.invocationId)
    await window.wallets?.actionLogOpened?.dismiss(shareOpen.invocationId);
}

async function acceptShareViewWalletTool() {
  const open = openByPermission("share_view");
  if (!open?.invocationId) return;
  if (shareBusyId === open.invocationId && open.lastType !== "execute_error")
    return;
  shareBusyId = open.invocationId;
  executedShareId = open.invocationId;
  executedShareDismissed = false;
  try {
    const walletRoute = requestedShareWalletRoute(open);
    const primary_address = await addWalletFromRoute(walletRoute);
    const viewkey = Bun.env[`vk${primary_address}`];
    if (!primary_address || !viewkey) {
      shareBusyId = null;
      return;
    }
    router.navigate(walletRouteToString(walletRoute));
    await window.wallets?.actionLogOpened?.execute(open.invocationId, {
      viewkey,
      primary_address,
    });
  } catch (err) {
    shareBusyId = null;
    throw err;
  }
}

export async function addWalletFromRoute(walletRoute: WalletRoute) {
  const seedphrase = Bun.env["SEEDPHRASE"];
  if (!seedphrase) return;
  const passphrase = await loadPassphrase();
  const spendkeySecretSeed = getWalletSecret({
    route: walletRoute,
    password: passphrase,
    seedphrase: seedphrase,
    coin_name: "monero",
    key_type: "spend",
  });

  let primary_address = await writeWalletSecretsToDotEnv(spendkeySecretSeed);

  await writeWalletToScanSettings({
    primary_address,
    wallet_route: walletRouteToString(walletRoute),
  });

  await initWallets();
  await window.wallets?.buildWallets();
  return primary_address;
}

function shareWalletToolStyles() {
  return html`
    <style>
      .tool-info {
        display: flex;
        flex-direction: column;
        box-shadow:
          inset 0 4px 12px rgba(0, 0, 0, 0.45),
          0 5px 8px rgba(0, 0, 0, 0.4);
        margin-top: 4px;
        font-size: 14px;
        margin-bottom: 12px;
        cursor: pointer;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-radius: 4px;
        padding: 8px 7px;
        margin-right: 12px;
        margin-left: 17px;
        margin-top: 12px;
      }
      .tool-info-error {
        border-color: #e74c3c;
        background-color: rgba(231, 76, 60, 0.1);
      }
      .context-href {
        width: 236px;
        word-wrap: break-word;
      }
      .grey-link {
        margin-top: 3px;
        text-decoration: underline;
        font-size: 10px;
        margin-bottom: 12px;
        cursor: pointer;
        color: rgba(255, 255, 255, 0.3);
      }
      .grey-link:hover {
        color: white;
      }
      .valid {
        color: greenyellow;
      }
      .invalid {
        color: #e74c3c;
      }
      .unverified {
        color: rgba(255, 255, 255, 0.3);
      }
      .tool-context {
        color: rgba(255, 255, 255, 0.7);
      }
      .tool-label {
        color: rgba(255, 255, 255, 0.5);
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
      }
      .tool-label-error {
        color: #e74c3c;
      }
      .tool-value {
        color: white;
        font-weight: 600;
      }
      .tool-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 4px;
      }
      .tool-hint {
        color: rgba(255, 255, 255, 0.6);
        font-size: 11px;
        font-style: italic;
        margin-top: 4px;
        margin-bottom: 4px;
        line-height: 1.4;
        /* room for two lines, so the plate keeps its size */
        height: 2.8em;
        overflow-y: auto;
      }
      .tool-actions {
        display: flex;
        gap: 8px;
        margin-top: 8px;
        margin-bottom: 4px;
      }
      .tool-action {
        box-shadow:
          inset 0 4px 12px rgba(0, 0, 0, 0.45),
          0 5px 8px rgba(0, 0, 0, 0.4);
        margin-left: 12px;
        margin-top: 4px;
        font-size: 14px;
        margin-bottom: 12px;
        cursor: pointer;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-radius: 4px;
        padding: 2px 4px;
        user-select: none;
      }
      .authorize-plate {
        overflow-wrap: anywhere;
      }
      .authorize-plate > .tool-label {
        margin-bottom: 8px;
      }
      .tool-wallet-choice {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 4px;
      }
      button.tool-action {
        background: transparent;
        color: inherit;
        font: inherit;
      }
      button.tool-action:disabled {
        opacity: 0.3;
        cursor: not-allowed;
        color: inherit;
      }
      .tool-action:hover {
        color: white;
      }
      .share-log-row {
        margin-top: 12px;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 11px;
      }
      .share-executed {
        color: rgba(255, 255, 255, 0.75);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .share-executed .tool-action,
      .share-log-btn {
        margin: 0;
        box-shadow:
          inset 0 4px 12px rgba(0, 0, 0, 0.45),
          0 5px 8px rgba(0, 0, 0, 0.4);
        font-size: 14px;
        font-weight: normal;
        line-height: normal;
        color: rgba(255, 255, 255, 0.75);
        background: transparent;
        cursor: pointer;
        border: 2px solid rgba(255, 255, 255, 0.3);
        border-radius: 4px;
        padding: 2px 4px;
        user-select: none;
        width: fit-content;
        flex: none;
      }
      .tool-action-accept {
        color: #00ff00;
      }
      .tool-action-dismiss {
        color: #ff4444;
      }
    </style>
  `;
}
