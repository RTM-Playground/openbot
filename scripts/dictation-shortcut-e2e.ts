import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

interface DictationShortcutE2E {
  readonly calls: () => number;
  readonly liveTracks: () => number;
}

declare global {
  interface Window {
    openbot: OpenBotDesktopApi;
    dictationShortcutE2E?: DictationShortcutE2E;
  }
}

const OUT = resolve(import.meta.dirname, "../.openbot-build/dictation-shortcut-e2e");
const STORAGE_KEY = "openbot:keyboard-shortcuts";
const ROW = '[data-settings-row="settings.shortcuts.command.toggleDictation"]';
const t = translateFor("en");

const agentArgument = process.argv.find((value) => value.startsWith("--agent="));
const AGENT = agentArgument?.slice("--agent=".length) ?? "";
assert.ok(AGENT, "Name a local agent with --agent=<name>.");

const instances = readDevInstanceRecords().filter(
  (record) => record.service === "app" && resolve(record.projectRoot) === resolve(process.cwd()),
);
assert.equal(instances.length, 1, "Start one dev app for this worktree first.");
const instance = instances[0];
assert.ok(instance);
assertMutationAllowed({
  command: "dictation-shortcut-e2e",
  allowMutations: process.argv.includes("--allow-mutations"),
  instanceNamed: true,
  target: instance.instanceId,
});
const logger = createOpenBotLogger("dictation-shortcut-e2e");
const session = await connectToDevApp(instance.remoteDebuggingPort, logger, {
  expectedRendererPort: instance.rendererPort,
  ownerPid: instance.pid,
});

const checks: { name: string; passed: boolean; detail: unknown }[] = [];
const check = (name: string, passed: boolean, detail: unknown = null) => {
  checks.push({ name, passed, detail });
  logger.info(`${passed ? "Passed" : "Failed"}: ${name}.`);
};

async function installMicrophone(page: Page): Promise<void> {
  await page.evaluate(() => {
    const context = new AudioContext();
    let calls = 0;
    const streams: MediaStream[] = [];
    navigator.mediaDevices.getUserMedia = async () => {
      calls += 1;
      await context.resume();
      const destination = context.createMediaStreamDestination();
      streams.push(destination.stream);
      return destination.stream;
    };
    window.dictationShortcutE2E = {
      calls: () => calls,
      liveTracks: () =>
        streams.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === "live").length,
    };
  });
}

function settingsTitle(page: Page) {
  return page.getByRole("heading", { level: 1, name: t("app.settingsPage.title"), exact: true });
}

async function openShortcutSettings(page: Page) {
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

async function openAgent(page: Page): Promise<void> {
  await page.getByRole("button", { name: new RegExp(`^${AGENT},`) }).click();
  await page.getByRole("heading", { name: AGENT, level: 1 }).waitFor();
  await page.getByRole("textbox", { name: t("composer.placeholder.message", { name: AGENT }) }).click();
}

const sentMessages = (page: Page) =>
  page.getByRole("article", { name: t("chat.row.label", { name: t("chat.message.you") }), exact: true });

const recordingBar = (page: Page) => page.getByLabel(t("composer.voice.recording"), { exact: true }).first();

async function writeOverrides(page: Page, value: string | null): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    },
    { key: STORAGE_KEY, value },
  );
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
}

const page = session.page;
page.setDefaultTimeout(15_000);
assert.equal(await page.evaluate(() => document.documentElement.lang), "en", "Set the app language to English.");
const savedOverrides = await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);
const platform = (await page.evaluate(() => window.openbot.getAppInfo())).platform;
const primary = platform === "darwin" ? "Meta" : "Control";
const chord = `${primary}+KeyD`;

try {
  await writeOverrides(page, null);
  const row = await openShortcutSettings(page);
  check(
    "settings: the dictation shortcut has a row with its default keys",
    (await row.innerText()).includes(t("settings.shortcuts.command.toggleDictation")),
  );
  mkdirSync(OUT, { recursive: true });
  await row.screenshot({ path: resolve(OUT, "settings-row.png") });
  await closeSettings(page);

  await installMicrophone(page);
  await openAgent(page);
  const sentBefore = await sentMessages(page).count();
  await page.keyboard.press(chord);
  await recordingBar(page).waitFor();
  check(
    "composer: the shortcut starts dictation",
    (await page.evaluate(() => window.dictationShortcutE2E?.calls() ?? 0)) === 1,
  );

  await page.keyboard.press(chord);
  await recordingBar(page).waitFor({ state: "hidden" });
  const liveTracks = await page.evaluate(() => window.dictationShortcutE2E?.liveTracks() ?? -1);
  check("composer: the second press stops dictation and releases the microphone", liveTracks === 0, liveTracks);
  await page.getByRole("button", { name: t("composer.voice.start"), exact: true }).waitFor();
  const sentAfter = await sentMessages(page).count();
  check("composer: the stop leaves the text in the box and sends nothing", sentAfter === sentBefore, {
    sentBefore,
    sentAfter,
  });

  const taken = JSON.stringify({
    searchChat: { ctrl: primary === "Control", alt: false, shift: false, meta: primary === "Meta", code: "KeyD" },
  });
  await writeOverrides(page, taken);
  const shadowed = await openShortcutSettings(page);
  const usedBy = t("settings.shortcuts.refused.taken", { command: t("settings.shortcuts.command.searchChat") });
  check(
    "settings: a saved key of another command wins over the new default",
    (await shadowed.innerText()).includes(usedBy),
  );
  await shadowed.screenshot({ path: resolve(OUT, "settings-row-taken.png") });
  await closeSettings(page);

  await installMicrophone(page);
  await openAgent(page);
  await page.keyboard.press(chord);
  const started = await recordingBar(page)
    .waitFor({ timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  check(
    "composer: the shortcut does not start dictation while another command owns the key",
    !started && (await page.evaluate(() => window.dictationShortcutE2E?.calls() ?? 0)) === 0,
  );
} finally {
  await writeOverrides(page, savedOverrides);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify({ platform, checks }, null, 2)}\n`);
  await session.close();
}

const failed = checks.filter((entry) => !entry.passed);
assert.equal(failed.length, 0, `Failed checks: ${failed.map((entry) => entry.name).join(", ")}`);
