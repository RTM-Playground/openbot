import { onSettled } from "solid-js";
import { matchesShortcut } from "../../keyboard-shortcut-preference";
import { insideOverlay } from "../window/workspace-shortcuts";

export interface DictationShortcutActions {
  readonly covered: () => boolean;
  readonly toggle: () => boolean;
}

export function useDictationShortcut(actions: DictationShortcutActions): void {
  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || actions.covered() || insideOverlay(event.target)) return;
      if (!matchesShortcut(event, "toggleDictation") || !actions.toggle()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
}
