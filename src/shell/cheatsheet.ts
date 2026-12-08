import { h } from "../core/dom";
import { shortcuts } from "../core/shortcuts";

let el: HTMLElement | null = null;

export function toggleCheatSheet() {
  if (el) {
    close();
    return;
  }
  const groups = new Map<string, typeof shortcuts>();
  for (const s of shortcuts) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    if (!groups.get(s.group)!.some((x) => x.keys === s.keys)) groups.get(s.group)!.push(s);
  }
  el = h(
    "div.overlay",
    { onclick: (e: Event) => e.target === el && close() },
    h(
      "div.cheatsheet.glass-strong.rb",
      { role: "dialog", "aria-label": "Keyboard shortcuts" },
      h("h2", null, "Keyboard Shortcuts"),
      h("div.cs-grid", null, ...[...groups].map(([g, list]) =>
        h("section", null, h("h3", null, g), ...list.map((s) => h("div.cs-row", null, h("span", null, s.label), h("kbd", null, s.keys)))),
      )),
    ),
  );
  document.body.append(el);
  requestAnimationFrame(() => el?.classList.add("in"));
}

function close() {
  const e = el;
  el = null;
  e?.classList.remove("in");
  setTimeout(() => e?.remove(), 250);
}

addEventListener("keydown", (e) => {
  if (e.key === "Escape" && el) close();
});
