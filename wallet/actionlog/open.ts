export function actionLogPageUrl(invocationId?: string, wallet?: string): string {
  const url = new URL(browser.runtime.getURL("actionlog.html"));
  if (wallet) url.searchParams.set("wallet", wallet);
  url.hash = invocationId ? `/invo/${invocationId}` : "/";
  return url.href;
}

async function actionLogTabs() {
  const base = browser.runtime.getURL("actionlog.html");
  return browser.tabs.query({ url: `${base}*` }) as Promise<
    { id?: number; url?: string }[]
  >;
}

export async function toggleActionLogPage(wallet?: string) {
  const open = await actionLogTabs();
  const ids = open.map((t) => t.id).filter((id): id is number => id != null);
  if (ids.length) {
    await browser.tabs.remove(ids);
    return;
  }
  await browser.tabs.create({ url: actionLogPageUrl(undefined, wallet) });
}

async function openActionLogRoute(hash: string, wallet?: string, toggle = false) {
  const open = await actionLogTabs();
  const tab = open[0];
  const url = new URL(tab?.url ?? actionLogPageUrl(undefined, wallet));
  url.hash = hash;
  if (tab?.id != null) {
    if (toggle && url.href === tab.url) {
      await browser.tabs.remove([tab.id]);
      return;
    }
    // Change only the route. Keep the open page and its in-memory filter.
    await browser.tabs.update(tab.id, {
      ...(url.href !== tab.url ? { url: url.href } : {}),
      active: true,
    });
    return;
  }
  await browser.tabs.create({ url: url.href });
}

export function openActionLogPage(invocationId?: string, wallet?: string) {
  return openActionLogRoute(invocationId ? `/invo/${invocationId}` : "/", wallet);
}

export function openActionLogTx(wallet: string, index: number | string, toggle = false) {
  return openActionLogRoute(`/tx/${wallet}/${index}`, wallet, toggle);
}
