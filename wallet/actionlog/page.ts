import {
  canRebroadcastTx,
  canReleaseInputs,
  convertBigIntAmount,
  getToolUiByPermissions,
  txFailed,
  type ActionLogEvent,
  type InvocationState,
  type TxLog,
  type FoundTransaction,
} from "@spirobel/monero-wallet-api/unpacked";
import { html, type MiniHtmlString } from "@spirobel/mininext";
import { actionLog, actionLogHeight, actionLogWallets, actionLogWalletsOpened } from "./init";
import { router } from "./router";
import { formatConfirmationEta, minedSpendHeight, txLogConfirmationEta } from "../sidebar/segments/toolInfo";
import { doubleSpendWarning, failedSendState, handoverRetryHint, selfSpendInputs, selfSpendLinks, sendFailureMessage, sendStatus } from "../failedSend";

export type LogWallet = {
  primary_address: string;
  wallet_route?: string;
  wallet_name?: string;
};

type InvocationWallet = Pick<
  InvocationState,
  "toolId" | "wallet_to_send_from_pa" | "wallet_slot" | "context_domain"
>;

export function matchesWallet(
  row: InvocationWallet,
  selectedWallet: string,
  wallets: LogWallet[],
  txWallet?: string,
): boolean {
  if (!selectedWallet) return true;
  const source = row.wallet_to_send_from_pa || txWallet;
  if (source) return source === selectedWallet;
  if (row.toolId !== "002" || row.context_domain === undefined) return false;

  // share calls use the main wallet for the page domain and slot
  const route = `main/${row.context_domain}/single/${row.wallet_slot ?? 0}`;
  return wallets.some(
    (wallet) =>
      wallet.primary_address === selectedWallet && wallet.wallet_route === route,
  );
}

export function walletFilterOptions(wallets: LogWallet[]) {
  const routes = new Map<string, string>();
  for (const wallet of wallets) {
    const route = wallet.wallet_route?.trim();
    if (wallet.primary_address && route) routes.set(wallet.primary_address, route);
  }
  return [
    { value: "", label: "all wallets" },
    ...[...routes].map(([value, label]) => ({ value, label })),
  ];
}

let walletFilter = new URLSearchParams(globalThis.window?.location?.search).get("wallet") ?? "";

type LogTab = "history" | "success" | "discarded" | "txlog";
let logTab: LogTab = "history";
let logPage = 1;
let pageInputFocused = false;
let edgeLeftCount = 0;
let edgeRightCount = 0;
const PAGE_SIZE = 5;

type TxLogRow = {
  wallet: string;
  log: TxLog & { index: number };
  inputsReserved: boolean;
  minedHeight?: number;
  recovery?: { original?: number; selfSpend?: number };
};

let txlogRecovery: { key: string; open: boolean; confirm: boolean; pending: boolean; error: string; rebroadcast?: "pending" | "submitted" } | undefined;

function txLogs(): TxLogRow[] {
  return actionLogWallets().flatMap((wallet) => {
    const cache = wallet.cache;
    const links = selfSpendLinks(cache);
    return wallet.tx_logs.map((log, index) => {
      const inputs = (log.inputs_index ?? []).flatMap((id) => {
        const input = cache.outputs[id];
        const owner = cache.pending_spent_utxos?.[id];
        return input && (owner === undefined || owner === index) ? [input] : [];
      });
      return {
        wallet: wallet.primary_address,
        log: { ...log, index },
        inputsReserved: txFailed(log) && failedSendState(cache, index, []).locked,
        minedHeight: minedSpendHeight(inputs),
        recovery: links.get(index),
      };
    });
  });
}

function formatTime(timestamp?: string | number) {
  if (timestamp === undefined || timestamp === "") return "";
  const t =
    typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(t)) return String(timestamp);
  return new Date(t).toLocaleString(undefined, {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function titleFor(row: { toolId?: string }) {
  if (row.toolId === "001")
    return getToolUiByPermissions(["spend"])?.openTitle ?? "001";
  if (row.toolId === "002")
    return getToolUiByPermissions(["share_view"])?.openTitle ?? "002";
  return row.toolId ?? "";
}

const styles = html`<style>
  .log-page {
    max-width: 720px;
    margin: 0 auto;
    padding: 0 16px 32px;
  }
  .log-tx-controls {
    display: flex;
    gap: 12px;
    flex: 1 1 290px;
    min-width: 0;
  }
  .log-wallet-filter {
    min-width: 0;
    flex: 1;
    padding: 10px 8px;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-radius: 4px;
    background: #333;
    color: white;
    font: inherit;
    font-size: 16px;
    color-scheme: dark;
  }
  .log-title {
    font-size: 18px;
    margin-bottom: 12px;
    user-select: none;
  }
  .log-home {
    cursor: pointer;
    text-decoration: underline;
    user-select: none;
    font-size: 14px;
    color: rgba(255, 255, 255, 0.6);
  }
  .log-home:hover {
    color: white;
  }
  .log-back {
    cursor: pointer;
    user-select: none;
    font-size: 16px;
    color: rgba(255, 255, 255, 0.85);
    margin-top: 24px;
    display: inline-block;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-radius: 4px;
    padding: 10px 20px;
  }
  .log-back:hover {
    color: white;
    border-color: rgba(255, 255, 255, 0.6);
  }
  .log-jump {
    cursor: pointer;
    user-select: none;
    display: inline-block;
    margin-top: 8px;
    margin-right: 8px;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-radius: 4px;
    padding: 2px 8px;
    color: rgba(255, 255, 255, 0.85);
  }
  button.log-jump { background: transparent; font: inherit; }
  .log-jump:hover {
    color: white;
    border-color: rgba(255, 255, 255, 0.6);
  }
  .log-info .log-jump {
    margin-bottom: 4px;
  }
  .log-recovery { margin-top: 16px; }
  .log-recovery > summary { cursor: pointer; }
  .log-recovery button:disabled { cursor: default; opacity: .65; }
  .log-rebroadcast { display: inline-grid; margin-bottom: 8px; }
  .log-rebroadcast::before { content: "rebroadcast"; visibility: hidden; }
  .log-rebroadcast::before, .log-rebroadcast span { grid-area: 1 / 1; }
  .log-recovery p, .log-recovery details { margin-top: 8px; }
  .log-row {
    border: 2px solid rgba(255, 255, 255, 0.2);
    border-radius: 4px;
    padding: 8px;
    margin-bottom: 8px;
    cursor: pointer;
    overflow: hidden;
  }
  .log-row:hover {
    border-color: rgba(255, 255, 255, 0.45);
  }
  .log-block-height {
    text-align: right;
    font-size: 12px;
    font-weight: 700;
    color: white;
  }
  .log-meta {
    color: rgba(255, 255, 255, 0.55);
    font-size: 12px;
    margin-top: 4px;
    word-wrap: break-word;
  }
  .log-address {
    word-wrap: break-word;
    display: block;
  }
  .log-status {
    color: rgba(255, 255, 255, 0.45);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    user-select: none;
  }
  .log-empty {
    user-select: none;
    color: rgba(255, 255, 255, 0.5);
  }
  .log-events > summary { cursor: pointer; }
  .log-event {
    font-size: 13px;
    margin-top: 6px;
    color: rgba(255, 255, 255, 0.8);
    word-wrap: break-word;
  }
  .log-info {
    border: 2px solid rgba(255, 255, 255, 0.2);
    border-radius: 4px;
    padding: 8px;
    margin: 12px 0;
  }
  .log-info-row {
    margin-bottom: 8px;
  }
  .log-info-label {
    color: rgba(255, 255, 255, 0.45);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    user-select: none;
  }
  .log-info-value {
    color: white;
    word-wrap: break-word;
  }
  a.log-info-value {
    color: white;
  }
  .log-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }
  .log-pager {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .log-page-btn {
    cursor: pointer;
    user-select: none;
    font-size: 16px;
    color: rgba(255, 255, 255, 0.85);
    display: inline-block;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-radius: 4px;
    padding: 6px 12px;
  }
  .log-page-btn:hover {
    color: white;
    border-color: rgba(255, 255, 255, 0.6);
  }
  .log-page-input {
    width: 3ch;
    box-sizing: content-box;
    font-size: 16px;
    color: rgba(255, 255, 255, 0.85);
    background: transparent;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-radius: 4px;
    padding: 6px 4px;
    text-align: center;
  }
  .log-tabs {
    display: flex;
    gap: 12px;
    margin-top: 16px;
    flex-wrap: wrap;
  }
  .log-tab {
    cursor: pointer;
    user-select: none;
    font-size: 16px;
    color: rgba(255, 255, 255, 0.55);
    display: inline-block;
    border: 2px solid rgba(255, 255, 255, 0.2);
    border-radius: 4px;
    padding: 10px 20px;
  }
  .log-tab:hover {
    color: white;
    border-color: rgba(255, 255, 255, 0.6);
  }
  .log-tab-active {
    color: white;
    border-color: rgba(255, 255, 255, 0.65);
  }
</style>`;

function tabRows(logs: TxLogRow[]): InvocationState[] {
  const all = (actionLog()?.invocations() ?? [])
    .filter((row) =>
      matchesWallet(
        row,
        walletFilter,
        actionLogWallets(),
        txlogForInvocation(row.invocationId, logs)?.wallet,
      ),
    )
    .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""));
  if (logTab === "success")
    return all.filter((r) => r.status === "done");
  if (logTab === "discarded")
    return all.filter(
      (r) => r.status === "dismissed" || r.status === "aborted",
    );
  return all;
}

type TransactionRow = TxLogRow | { wallet: string; transaction: FoundTransaction };

function txlogRows(logs: TxLogRow[]): TransactionRow[] {
  const wallets = actionLogWallets().filter((wallet) => !walletFilter || wallet.primary_address === walletFilter);
  const findLog = (wallet: string, log?: TxLog) => log && logs.find((row) => row.wallet === wallet &&
    row.log.timestamp === log.timestamp && row.log.signed_tx === log.signed_tx);
  const pending = wallets.flatMap((wallet) => (wallet.prepending_txs ?? []).toReversed().flatMap((tx) => {
    const row = findLog(wallet.primary_address, tx.txlog);
    return row ? [row] : [];
  }));
  const mined = wallets.flatMap((wallet) => (wallet.transactions ?? []).toReversed().map((transaction) => ({
    row: findLog(wallet.primary_address, transaction.txlog) ?? { wallet: wallet.primary_address, transaction },
    height: transaction.outputs[0]?.block_height ?? minedSpendHeight(transaction.inputs, transaction.tx_hash) ?? 0,
    time: (transaction.outputs[0]?.block_timestamp ?? transaction.inputs.find((input) => input.spent_in_tx_hash === transaction.tx_hash)?.spent_block_timestamp ?? 0) * 1000,
  })));
  if (wallets.length > 1) mined.sort((a, b) => b.height - a.height);
  const inHistory = new Set<TransactionRow>([...pending, ...mined.map((tx) => tx.row)]);
  const extra = logs
    .filter((row) => (!walletFilter || row.wallet === walletFilter) && !inHistory.has(row))
    .sort((a, b) => b.log.timestamp - a.log.timestamp);
  const rows: TransactionRow[] = [...pending];
  let next = 0;
  for (const tx of mined) {
    while (next < extra.length && extra[next]!.log.timestamp >= tx.time)
      rows.push(extra[next++]!);
    rows.push(tx.row);
  }
  return [...rows, ...extra.slice(next)];
}

function txlogForInvocation(invocationId: string, logs: TxLogRow[]): TxLogRow | null {
  const rows = logs.filter(
    (row) => row.log.invocationId === invocationId,
  );
  rows.sort((a, b) => b.log.timestamp - a.log.timestamp);
  return rows[0] ?? null;
}

function openToolCall(invocationId: string) {
  pageInputFocused = false;
  router.navigate("/invo/:invocationId", { invocationId });
}

function openTxRow(wallet: string, index: number | string) {
  pageInputFocused = false;
  router.navigate("/tx/:wallet/:index", { wallet, index: String(index) });
}

function txStatus(log: TxLog, recovery?: TxLogRow["recovery"]): string {
  if (recovery?.selfSpend !== undefined) return "inputs used by self spend";
  if (recovery?.original !== undefined) return "self spend sent";
  const status = sendStatus(log);
  return status.style === "success" ? "accepted for broadcast" : status.message;
}

function txEtaLine(row: TxLogRow) {
  const eta = txLogConfirmationEta(row.log, actionLogHeight(), row.minedHeight);
  return eta
    ? html`<div class="log-meta">confirmation ETA: ${formatConfirmationEta(eta)}</div>`
    : "";
}

function txlogItem(row: TransactionRow) {
  const sendLog = "log" in row ? row.log : undefined;
  const transaction = "transaction" in row ? row.transaction : actionLogWallets()
    .find((wallet) => wallet.primary_address === row.wallet)?.transactions.find((tx) => sendLog && tx.txlog &&
      tx.txlog.timestamp === sendLog.timestamp && tx.txlog.signed_tx === sendLog.signed_tx);
  const blockHeight = transaction?.outputs[0]?.block_height ?? (transaction ? minedSpendHeight(transaction.inputs, transaction.tx_hash) : undefined) ?? sendLog?.height;
  const blockNumber = blockHeight === undefined ? "" : html`<div class="log-block-height">${blockHeight}</div>`;
  if ("transaction" in row) {
    const tx = row.transaction;
    const output = tx.outputs[0];
    return html`<div class="log-row" id="transaction-${row.wallet.slice(0, 8)}-${tx.tx_hash}" onclick=${() => openTxRow(row.wallet, tx.tx_hash)}>
      <div class="log-status">${tx.amount > 0n ? "received" : "sent"}</div>
      <div>${formatTime((output?.block_timestamp ?? 0) * 1000)}</div>
      <div>${convertBigIntAmount(tx.amount)} XMR</div>
      <div class="log-address">${tx.tx_hash}</div>
      <div class="log-address">wallet: ${row.wallet.slice(0, 12)}…</div>
      ${blockNumber}
    </div>`;
  }
  const log = row.log;
  const id = `txlog-${row.wallet.slice(0, 8)}-${log.index}`;
  const toolBtn = `toolbtn-${row.wallet.slice(0, 8)}-${log.index}`;
  const payments = (log.payments ?? [])
    .map((p) => `${p.amount ?? ""} ${p.address ?? ""}`)
    .join(" | ");
  const invocationId = log.invocationId;
  return html`<div class="log-row" id="${id}" onclick=${() => openTxRow(row.wallet, log.index)}>
    <div class="log-status">${txStatus(log, row.recovery)}</div>
    <div>${formatTime(log.timestamp)}</div>
    ${row.inputsReserved ? html`<div class="log-meta">inputs reserved</div>` : ""}
    <div class="log-meta">
      ${log.error ? sendFailureMessage(log.error) : ""} ${payments}
      ${log.inputs_index?.length
        ? html`<span class="log-address">inputs: ${log.inputs_index.join(", ")}</span>`
        : ""}
      <span class="log-address">wallet: ${row.wallet.slice(0, 12)}… height: ${log.height ?? ""}</span>
    </div>
    ${txEtaLine(row)}
    ${log.invocationId
      ? html`<div
          class="log-jump"
          id="${toolBtn}"
          onclick=${(ev: Event) => {
            ev.stopPropagation();
            if (invocationId) openToolCall(invocationId);
          }}
        >
          tool call
        </div>`
      : ""}
    ${blockNumber}
  </div>`;
}

function walletDropdown(): MiniHtmlString {
  const options = walletFilterOptions(actionLogWallets());
  const chosen = options.find((option) => option.value === walletFilter);
  return html`<select
    class="log-wallet-filter"
    id="log-wallet"
    aria-label="wallet"
    title="${chosen?.label ?? ""}"
    onfocus=${() => {
      pageInputFocused = false;
    }}
    onchange=${(ev: Event) => {
      walletFilter = (ev.currentTarget as HTMLSelectElement).value;
      logPage = 1;
      pageInputFocused = false;
    }}
  >
    ${options.map(
      (option) =>
        html`<option value="${option.value}" selected=${option.value === walletFilter}>
          ${option.label}
        </option>`,
    )}
  </select>`;
}

function chooseTab(tab: LogTab) {
  pageInputFocused = false;
  logTab = tab;
  logPage = 1;
}
function turnPage(page: number) {
  pageInputFocused = false;
  logPage = page;
}
function typePage(ev: Event, pages: number) {
  const n = parseInt((ev.currentTarget as HTMLInputElement).value, 10);
  if (!Number.isFinite(n)) return;
  logPage = Math.min(pages, Math.max(1, n));
}
// two arrow presses at the edge of the page field leave it, so the arrows turn pages again
function pageFieldKeys(ev: KeyboardEvent) {
  const input = ev.currentTarget as HTMLInputElement;
  if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") {
    edgeLeftCount = 0;
    edgeRightCount = 0;
    return;
  }
  const pos = input.selectionStart ?? 0;
  const collapsed = pos === (input.selectionEnd ?? 0);
  if (ev.key === "ArrowLeft" && collapsed && pos <= 0) {
    edgeLeftCount += 1;
    edgeRightCount = 0;
    if (edgeLeftCount >= 2) {
      edgeLeftCount = 0;
      pageInputFocused = false;
      input.blur();
    }
  } else if (ev.key === "ArrowRight" && collapsed && pos >= input.value.length) {
    edgeRightCount += 1;
    edgeLeftCount = 0;
    if (edgeRightCount >= 2) {
      edgeRightCount = 0;
      pageInputFocused = false;
      input.blur();
    }
  } else {
    edgeLeftCount = 0;
    edgeRightCount = 0;
  }
}

function listKeys(pages: number) {
  document.onkeydown = (ev) => {
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      pageInputFocused = false;
      logPage =
        ev.key === "ArrowLeft"
          ? Math.max(1, logPage - 1)
          : Math.min(pages, logPage + 1);
      return;
    }
    const tabs: Record<string, LogTab> = {
      h: "history",
      s: "success",
      d: "discarded",
      t: "txlog",
    };
    const tab = tabs[ev.key.toLowerCase()];
    if (!tab) return;
    pageInputFocused = false;
    logTab = tab;
    logPage = 1;
  };
  // a rebuilt page field gets the focus back
  const input = document.getElementById("log-page") as HTMLInputElement | null;
  if (input && pageInputFocused && document.activeElement !== input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

function listPage(): MiniHtmlString {
  if (walletFilter && !walletFilterOptions(actionLogWallets()).some((option) => option.value === walletFilter)) {
    walletFilter = "";
    logPage = 1;
  }
  const logs = txLogs();
  const isTx = logTab === "txlog";
  const transactions = isTx ? txlogRows(logs) : [];
  const calls = isTx ? [] : tabRows(logs);
  const total = isTx ? transactions.length : calls.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (logPage > pages) logPage = pages;
  if (logPage < 1) logPage = 1;
  const start = (logPage - 1) * PAGE_SIZE;
  const items = isTx
    ? transactions
        .slice(start, start + PAGE_SIZE)
        .map(txlogItem)
    : calls
        .slice(start, start + PAGE_SIZE)
        .map((row) => {
          const id = `row-${row.invocationId}`;
          const tx = txlogForInvocation(row.invocationId, logs);
          const txBtn = `txbtn-${row.invocationId}`;
          const openRow = () => {
            pageInputFocused = false;
            router.navigate("/invo/:invocationId", {
              invocationId: row.invocationId,
            });
          };
          return html`<div class="log-row" id="${id}" onclick=${openRow}>
      <div class="log-status">${row.status}</div>
      <div>${titleFor(row)}</div>
      <div class="log-meta">
        ${row.error ?? ""} ${row.amount ?? ""} ${row.context_domain ?? ""}
        ${formatTime(row.timestamp)}
        ${row.address
          ? html`<span class="log-address">${row.address}</span>`
          : ""}
      </div>
      ${row.toolId === "001" && tx ? txEtaLine(tx) : ""}
      ${tx
        ? html`<div
            class="log-jump"
            id="${txBtn}"
            onclick=${(ev: Event) => {
              ev.stopPropagation();
              openTxRow(tx.wallet, tx.log.index);
            }}
          >
            txlog
          </div>`
        : ""}
    </div>`;
        });
  listKeys(pages);
  return html`<div class="log-page">
    ${styles}
    <div class="log-top">
      <div class="log-title">action log</div>
      <div class="log-pager">
        <input
          class="log-page-input"
          id="log-page"
          value="${logPage}"
          maxlength="3"
          inputmode="numeric"
          onfocus=${() => {
            pageInputFocused = true;
          }}
          oninput=${(ev: Event) => typePage(ev, pages)}
          onkeydown=${pageFieldKeys}
        />
        <div class="log-page-btn" id="log-prev" onclick=${() => turnPage(Math.max(1, logPage - 1))}>&lt;</div>
        <div class="log-page-btn" id="log-next" onclick=${() => turnPage(Math.min(pages, logPage + 1))}>&gt;</div>
      </div>
    </div>
    ${total
      ? html`<div>${items}</div>`
      : html`<div class="log-empty">${isTx ? "no sends" : "no tool calls"}</div>`}
    ${walletFilter && !isTx
      ? html`<div class="log-meta">Calls with no wallet are shown under all wallets.</div>`
      : ""}
    <div class="log-tabs">
      <div class="log-tab${logTab === "history" ? " log-tab-active" : ""}" id="log-tab-history" onclick=${() => chooseTab("history")}>history</div>
      <div class="log-tab${logTab === "success" ? " log-tab-active" : ""}" id="log-tab-success" onclick=${() => chooseTab("success")}>success</div>
      <div class="log-tab${logTab === "discarded" ? " log-tab-active" : ""}" id="log-tab-discarded" onclick=${() => chooseTab("discarded")}>discarded</div>
      <div class="log-tx-controls">
        <div class="log-tab${logTab === "txlog" ? " log-tab-active" : ""}" id="log-tab-txlog" onclick=${() => chooseTab("txlog")}>txlog</div>
        ${walletDropdown()}
      </div>
    </div>
  </div>`;
}

function eventLine(timestamp: string | number, value: string | MiniHtmlString): MiniHtmlString {
  return html`<div class="log-event"><span class="log-event-time">${formatTime(timestamp)}</span> ${value}</div>`;
}

function toolEventLine(ev: ActionLogEvent): MiniHtmlString {
  return eventLine(ev.timestamp, html`${ev.type} ${ev.stage}
    ${ev.valid ?? ""} ${ev.ok === undefined ? "" : ev.ok ? "ok" : "fail"}
    ${ev.error ? ` · ${ev.error}` : ""}`);
}

function addInfoRow(
  rows: MiniHtmlString[],
  label: string,
  value?: string | number | boolean,
) {
  if (value === undefined || value === "") return;
  const text =
    typeof value === "boolean" ? (value ? "yes" : "") : String(value);
  if (!text) return;
  rows.push(html`<div class="log-info-row">
    <div class="log-info-label">${label}</div>
    <div class="log-info-value">${text}</div>
  </div>`);
}

function addPageLink(rows: MiniHtmlString[], href?: string) {
  if (!href) return;
  rows.push(html`<div class="log-info-row">
    <div class="log-info-label">page</div>
    <a class="log-info-value" href="${href}" target="_blank" rel="noopener noreferrer">${href}</a>
  </div>`);
}

function invoRows(head?: InvocationState | null): MiniHtmlString[] {
  if (!head) return [];
  const rows: MiniHtmlString[] = [];
  addInfoRow(rows, "error", head.error);
  const handover = [...head.events].reverse().find((event) => event.handover)?.handover as { ok?: boolean; error?: string } | undefined;
  if (handover) {
    addInfoRow(rows, "merchant handover", handover.ok ? "done" : "failed");
    addInfoRow(rows, "handover error", handover.error);
  }
  addInfoRow(rows, "amount", head.amount);
  addInfoRow(rows, "address", head.address);
  addInfoRow(rows, "from", head.wallet_to_send_from_pa);
  addInfoRow(rows, "wallet slot", head.wallet_slot);
  addInfoRow(rows, "valid", head.valid);
  addInfoRow(rows, "no check", head.no_check);
  addInfoRow(rows, "context", head.context_domain);
  addInfoRow(rows, "destination", head.destination_domain);
  addPageLink(rows, head.context_href);
  addInfoRow(rows, "found in", head.found_in);
  addInfoRow(rows, "link", head.link);
  addInfoRow(rows, "link text", head.linkText);
  addInfoRow(rows, "time", formatTime(head.timestamp));
  return rows;
}

function invoInfo(
  rows: MiniHtmlString[],
  extra?: MiniHtmlString,
): MiniHtmlString {
  if (!rows.length && !extra) return html``;
  return html`<div class="log-info">${html`<div>${rows}</div>`}${extra ?? ""}</div>`;
}

function txInfoRows({ log, wallet, recovery }: TxLogRow): MiniHtmlString[] {
  const rows: MiniHtmlString[] = [];
  addInfoRow(rows, "time", formatTime(log.timestamp));
  addInfoRow(rows, "recorded send height", log.height);
  if (log.broadcast_accepted || log.error || log.sendResult) addInfoRow(rows, "send result", txStatus(log));
  const error = log.error || log.sendResult?.reason;
  addInfoRow(rows, "error", error ? sendFailureMessage(error) : undefined);
  if (log.inputs_unlocked) addInfoRow(rows, "input status", "released");
  if (recovery?.selfSpend !== undefined) addInfoRow(rows, "recovery", "self spend accepted for broadcast");
  addInfoRow(rows, "input indexes", (log.inputs_index ?? []).join(", "));
  for (const payment of log.payments ?? []) {
    const atomic = BigInt(payment.amount || "0");
    const value = atomic > 0n ? `${convertBigIntAmount(atomic)} XMR` : "";
    addInfoRow(rows, "output", [value, payment?.address].filter(Boolean).join(" "));
  }
  addInfoRow(rows, "wallet", wallet);
  return rows;
}

function goHome() {
  router.navigate("/");
}

function detailPage(invocationId: string): MiniHtmlString {
  document.onkeydown = null;
  const tx = txlogForInvocation(invocationId, txLogs());

  const head =
    (actionLog()?.invocations() ?? []).find(
      (r) => r.invocationId === invocationId,
    ) ?? null;
  const evs = head?.events ?? [];
  const status = head?.status ?? "";
  const retryHint = handoverRetryHint(head, actionLogWallets());
  const retry = () => void actionLog()?.execute(invocationId, { retryHandover: true });

  return html`<div class="log-page">
    ${styles}
    <div class="log-home" id="log-home" onclick=${goHome}>action log</div>
    <div class="log-title">${head ? titleFor(head) : "tool call"}</div>
    <div class="log-status">${status}</div>
    ${invoInfo(
      invoRows(head),
      tx
        ? html`<div class="log-jump" id="open-txlog" onclick=${() => openTxRow(tx.wallet, tx.log.index)}>txlog</div>`
        : undefined,
    )}
    ${head?.toolId === "001" && tx ? txEtaLine(tx) : ""}
    ${retryHint ? html`<div id="handover-hint">${retryHint}
      <div class="log-jump" id="retry-handover" onclick=${retry}>retry handover</div></div>` : html`<span hidden></span>`}
    ${evs.length
      ? html`<details class="log-events">
          <summary>events</summary>
          ${evs.map(toolEventLine)}
        </details>`
      : html`<div class="log-empty">no events</div>`}
    <div class="log-back" id="log-back" onclick=${goHome}>back</div>
  </div>`;
}

function txRecoveryActions(row: TxLogRow) {
  const wallets = actionLogWalletsOpened();
  if (!wallets) return "";
  const wallet = wallets.wallets.find((wallet) => wallet.primary_address === row.wallet);
  if (!wallet) return "";
  const canRelease = canReleaseInputs(wallet.cache, row.log.index);
  const canRebroadcast = canRebroadcastTx(wallet.cache, row.log.index);
  const canSelfSpend = wallet.wallet_route && selfSpendInputs(wallet.cache, row.log.index).length > 0;

  const key = `${row.wallet}:${row.log.index}`;
  if (txlogRecovery?.key !== key) txlogRecovery = { key, open: txFailed(row.log), confirm: false, pending: false, error: "" };
  const state = txlogRecovery;
  const showRebroadcast = canRebroadcast || state.rebroadcast;
  if (!canRelease && !showRebroadcast && !canSelfSpend && !state.error) return "";
  const rebroadcastLabel = state.rebroadcast === "pending" ? "sending…" : state.rebroadcast ?? "rebroadcast";
  const params = { primary_address: row.wallet, tx_log_index: row.log.index };
  async function recover(action: () => Promise<unknown>, rebroadcast = false) {
    if (state.pending) return;
    state.pending = true;
    state.error = "";
    state.rebroadcast = rebroadcast ? "pending" : undefined;
    try {
      await action();
      state.confirm = false;
      if (rebroadcast) state.rebroadcast = "submitted";
    } catch (error) {
      state.error = sendFailureMessage(error);
      state.rebroadcast = undefined;
    } finally {
      state.pending = false;
    }
  }

  return html`<details class="log-recovery" id="txlog-actions" open=${state.open}>
    <summary onclick=${(event: Event) => { event.preventDefault(); state.open = !state.open; }}>actions</summary>
    ${canRelease ? html`<p>The inputs for this transaction are reserved.</p>` : ""}
    ${showRebroadcast ? html`<button type="button" class="log-jump log-rebroadcast" id="txlog-rebroadcast" disabled=${state.pending || !canRebroadcast} onclick=${() => void recover(() => wallets.rebroadcastTx(params), true)}><span aria-live="polite">${rebroadcastLabel}</span></button>` : ""}
    ${canRelease && !state.confirm ? html`<button type="button" class="log-jump" id="txlog-free-inputs" disabled=${state.pending} onclick=${() => { state.confirm = true; }}>free inputs</button>` : ""}
    ${canSelfSpend ? html`<button type="button" class="log-jump" id="txlog-self-spend" aria-describedby="txlog-self-spend-hint" disabled=${state.pending} onclick=${() => void recover(() => wallets.actionLogOpened.openSidebar({ metadata: { self_spend: { wallet: row.wallet, index: row.log.index } } }))}>self spend</button>
    <p id="txlog-self-spend-hint">Prepare a new payment to this wallet with the listed inputs.${canRelease ? " Free them before you send." : ""}</p>` : ""}
    ${canRelease && state.confirm ? html`<div id="txlog-release-confirmation">
      <p>The original transaction can still be accepted after you free its inputs.</p>
      <details><summary>why a new spend can affect privacy</summary><p>${doubleSpendWarning}</p></details>
      <button type="button" class="log-jump" id="txlog-confirm-release" disabled=${state.pending} onclick=${() => void recover(() => wallets.releaseInputs(params))}>confirm</button>
      <button type="button" class="log-jump" id="txlog-cancel-release" disabled=${state.pending} onclick=${() => { state.confirm = false; }}>cancel</button>
    </div>` : ""}
    ${row.log.inputs_unlocked ? html`<p>inputs released</p>` : ""}
    ${state.error ? html`<p role="alert">${state.error}</p>` : ""}
  </details>`;
}

function txLogEvents(log: TxLog, selfSpendAttempt?: number | null) {
  return html`<details class="log-events" id="txlog-events">
    <summary>events</summary>
    ${eventLine(log.timestamp, "transaction recorded")}
    ${log.last_broadcast_at ? eventLine(log.last_broadcast_at, "broadcast attempted") : ""}
    ${selfSpendAttempt ? eventLine(selfSpendAttempt, "self spend broadcast attempted") : ""}
  </details>`;
}

function txLogNavigation({ log, recovery, wallet }: TxLogRow) {
  const toolCallId = log.invocationId;
  const selfSpend = recovery?.selfSpend;
  const original = recovery?.original;
  return html`${toolCallId
    ? html`<button type="button" class="log-jump" id="open-tool-call" onclick=${() => openToolCall(toolCallId)}>tool call</button>`
    : ""}
  ${selfSpend !== undefined
    ? html`<button type="button" class="log-jump" id="open-self-spend-tx" onclick=${() => openTxRow(wallet, selfSpend)}>view self spend</button>`
    : ""}
  ${original !== undefined
    ? html`<button type="button" class="log-jump" id="open-original-tx" onclick=${() => openTxRow(wallet, original)}>view original failed send</button>`
    : ""}`;
}

function txlogPage(wallet: string, index: string): MiniHtmlString {
  document.onkeydown = null;
  const logs = txLogs();
  const row = logs.find((item) => item.wallet === wallet && String(item.log.index) === index);
  if (!row) {
    const tx = actionLogWallets().find((item) => item.primary_address === wallet)?.transactions.find((tx) => tx.tx_hash === index);
    if (tx) {
      const rows: MiniHtmlString[] = [];
      addInfoRow(rows, "transaction hash", tx.tx_hash);
      addInfoRow(rows, "amount", `${convertBigIntAmount(tx.amount)} XMR`);
      addInfoRow(rows, "status", tx.status.status);
      const output = tx.outputs[0];
      if (output) {
        addInfoRow(rows, "time", formatTime(output.block_timestamp * 1000));
        addInfoRow(rows, "block height", output.block_height);
        addInfoRow(rows, "payment ID", output.payment_id);
        addInfoRow(rows, "subaddress index", output.subaddress_index ?? undefined);
      }
      addInfoRow(rows, "wallet", wallet);
      return html`<div class="log-page">${styles}
        <div class="log-home" id="log-home" onclick=${goHome}>action log</div>
        <div class="log-title">transaction</div>
        ${invoInfo(rows)}
        <div class="log-back" id="log-back" onclick=${goHome}>back</div>
      </div>`;
    }
  }
  const selfSpend = logs.find((item) => item.wallet === wallet && item.log.index === row?.recovery?.selfSpend);
  return html`<div class="log-page">
    ${styles}
    <div class="log-home" id="log-home" onclick=${goHome}>action log</div>
    <div class="log-title">txlog</div>
    <div class="log-status">${row ? txStatus(row.log, row.recovery) : ""}</div>
    ${row ? invoInfo(txInfoRows(row), txLogNavigation(row)) : html`<div class="log-empty">no send</div>`}
    ${row ? txEtaLine(row) : ""}
    ${row ? txRecoveryActions(row) : ""}
    ${row ? txLogEvents(row.log, selfSpend?.log.last_broadcast_at) : ""}
    <div class="log-back" id="log-back" onclick=${goHome}>back</div>
  </div>`;
}

export function actionLogList() {
  txlogRecovery = undefined;
  return listPage();
}

export function actionLogDetail(params: { invocationId: string }) {
  txlogRecovery = undefined;
  return detailPage(params.invocationId);
}

export function actionLogTx(params: { wallet: string; index: string }) {
  logTab = "txlog";
  return txlogPage(params.wallet, params.index);
}
