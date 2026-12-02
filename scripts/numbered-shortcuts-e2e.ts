import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

interface NumberedShortcutsE2E {
  readonly reached: () => string[];
  readonly clear: () => void;
}

declare global {
  interface Window {
    openbot: OpenBotDesktopApi;
    numberedShortcutsE2E?: NumberedShortcutsE2E;
  }
}

const OUT = resolve(import.meta.dirname, "../.openbot-build/numbered-shortcuts-e2e");
const STORAGE_KEY = "openbot:keyboard-shortcuts";
const ROW = '[data-settings-row="settings.shortcuts.command.switchServer"]';
const t = translateFor("en");

const instances = readDevInstanceRecords().filter(
  (record) => record.service === "app" && resolve(record.projectRoot) === resolve(process.cwd()),
);
assert.equal(instances.length, 1, "Start one dev app for this worktree first.");
const instance = instances[0];
assert.ok(instance);
assertMutationAllowed({
  command: "numbered-shortcuts-e2e",
  allowMutations: process.argv.includes("--allow-mutations"),
  instanceNamed: true,
  target: instance.instanceId,
});
const logger = createOpenBotLogger("numbered-shortcuts-e2e");
const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
  expectedRendererPort: instance.rendererPort,
  ownerPid: instance.pid,
});

const checks: { name: string; passed: boolean; detail: unknown }[] = [];
const check = (name: string, passed: boolean, detail: unknown = null) => {
  checks.push({ name, passed, detail });
  logger.info(`${passed ? "Passed" : "Failed"}: ${name}.`);
};

function settingsTitle(page: Page) {
  return page.getByRole("heading", { level: 1, name: t("app.settingsPage.title"), exact: true });
}

async function openKeyboardSettings(page: Page) {
  const title = settingsTitle(page);
  if (!(await title.isVisible()))
    await page
      .getByRole("navigation", { name: t("app.rail.label") })
      .getByRole("button", { name: t("app.rail.settings"), exact: true })
      .click();
  await title.waitFor();
  await page.getByRole("tab", { name: t("settings.tab.keyboard.title"), exact: true }).click();
  const row = page.locator(ROW);
  await row.waitFor();
  return row;
}

async function closeSettings(page: Page) {
  await settingsTitle(page).focus();
  await page.keyboard.press("Escape");
  await settingsTitle(page).waitFor({ state: "hidden" });
}

async function restart(page: Page, value: string | null): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    },
    { key: STORAGE_KEY, value },
  );
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("navigation", { name: t("app.rail.label") }).waitFor();
}

async function watchUnhandledKeys(page: Page): Promise<void> {
  await page.evaluate(() => {
    const reached: string[] = [];
    window.addEventListener("keydown", (event) => {
      if (/^Digit[1-9]$/.test(event.code)) reached.push(event.code);
    });
    window.numberedShortcutsE2E = { reached: () => [...reached], clear: () => reached.splice(0) };
  });
}

async function serverKeyHandled(page: Page, chord: string): Promise<boolean> {
  await page.evaluate(() => window.numberedShortcutsE2E?.clear());
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press(chord);
  const reached = await page.evaluate(() => window.numberedShortcutsE2E?.reached() ?? []);
  return reached.length === 0;
}

async function recordKeys(page: Page, chord: string): Promise<string> {
  const row = await openKeyboardSettings(page);
  await row
    .getByRole("button", {
      name: t("settings.shortcuts.change", { command: t("settings.shortcuts.command.switchServer") }),
    })
    .click();
  await page.keyboard.press(chord);
  return row.innerText();
}

const savedShortcuts = (page: Page) => page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);

const page = session.page;
page.setDefaultTimeout(15_000);
assert.equal(await page.evaluate(() => document.documentElement.lang), "en", "Set the app language to English.");
const original = await savedShortcuts(page);
const platform = (await page.evaluate(() => window.openbot.getAppInfo())).platform;
const primary = platform === "darwin" ? "Meta" : "Control";
const otherModifiers = platform === "darwin" ? "Meta+Alt" : "Control+Alt";

try {
  await restart(page, null);
  const row = await openKeyboardSettings(page);
  mkdirSync(OUT, { recursive: true });
  await row.screenshot({ path: resolve(OUT, "switch-server-default.png") });
  const changeButton = row.getByRole("button", {
    name: t("settings.shortcuts.change", { command: t("settings.shortcuts.command.switchServer") }),
  });
  check("settings: Switch server has a button that changes its keys", (await changeButton.count()) === 1);
  await closeSettings(page);

  await watchUnhandledKeys(page);
  check("default: the primary key with 1 opens server 1", await serverKeyHandled(page, `${primary}+Digit1`));
  check(
    "default: the primary key with 9 does nothing when there is no ninth server",
    !(await serverKeyHandled(page, `${primary}+Digit9`)),
  );

  const invalid = await recordKeys(page, "Shift+Digit3");
  check("settings: Shift with a digit is refused", invalid.includes(t("settings.shortcuts.refused.invalid")), invalid);
  const letter = await recordKeys(page, `${otherModifiers}+KeyJ`);
  check("settings: a letter is refused", letter.includes(t("settings.shortcuts.refused.invalid")), letter);
  await page.keyboard.press("Escape");

  await recordKeys(page, `${otherModifiers}+Digit5`);
  const saved = await savedShortcuts(page);
  const parsed = saved ? JSON.parse(saved) : null;
  check(
    "settings: a pressed digit saves the modifiers for the whole 1–9 range",
    parsed?.switchServer?.code === "Digit1" && parsed.switchServer.alt === true,
    parsed,
  );
  await page.locator(ROW).screenshot({ path: resolve(OUT, "switch-server-changed.png") });
  await closeSettings(page);

  await restart(page, saved);
  await watchUnhandledKeys(page);
  check("changed: the new modifiers with 1 open server 1", await serverKeyHandled(page, `${otherModifiers}+Digit1`));
  check("changed: the old primary key with 1 is free again", !(await serverKeyHandled(page, `${primary}+Digit1`)));

  const legacy = JSON.stringify({ switchServer: { ctrl: true, alt: false, shift: false, meta: false, code: "KeyJ" } });
  await restart(page, legacy);
  await watchUnhandledKeys(page);
  check(
    "storage: a saved value that is not a digit range is ignored",
    await serverKeyHandled(page, `${primary}+Digit1`),
  );
} finally {
  await restart(page, original);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify({ platform, checks }, null, 2)}\n`);
  await session.close();
}

const failed = checks.filter((entry) => !entry.passed);
assert.equal(failed.length, 0, `Failed checks: ${failed.map((entry) => entry.name).join(", ")}`);
