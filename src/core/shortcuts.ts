// Keyboard shortcuts, collected so the cheat sheet (`?`) can list them.
export interface Shortcut {
  keys: string; // display, e.g. "⌘1"
  label: string;
  group: string;
  match: (e: KeyboardEvent) => boolean;
  run: (e: KeyboardEvent) => void;
}

export const shortcuts: Shortcut[] = [];

export function addShortcut(s: Shortcut) {
  shortcuts.push(s);
}

export const cmd = (key: string) => (e: KeyboardEvent) =>
  (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === key.toLowerCase();

export function initShortcuts() {
  addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    for (const s of shortcuts) {
      if (typing && !(e.metaKey || e.ctrlKey) && e.key !== "Escape") continue;
      if (s.match(e)) {
        e.preventDefault();
        s.run(e);
        return;
      }
    }
  });
}
