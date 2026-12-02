import type { ChatVisualKey } from "@openbot/contracts/chat-visual";
import { SHORTCUT_COMMANDS } from "@openbot/ui/features/settings/keyboard-shortcuts";
import { matchesShortcut } from "../../keyboard-shortcut-preference";
import { isOpenSettingsShortcut } from "../settings/settings-shortcut";

export function isChatVisualAppShortcut(key: ChatVisualKey): boolean {
  return isOpenSettingsShortcut(key) || SHORTCUT_COMMANDS.some((command) => matchesShortcut(key, command));
}
