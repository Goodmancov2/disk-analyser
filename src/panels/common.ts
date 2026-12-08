// Shared bits for the list views: a header with title, scope and controls.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { store, setFocus, nodeInfo, on } from "../core/store";

/** "In: Folder ✕" — the views look inside the folder the map is zoomed to. */
export function scopeChip(): HTMLElement {
  const el = h("span.scope");
  const render = async () => {
    clear(el);
    if (!store.tree) return;
    if (store.focus === 0) {
      el.append(sf("internaldrive", 11), h("span", null, store.tree.label));
      return;
    }
    const info = await nodeInfo(store.focus);
    el.append(sf("folder", 11), h("span", null, info?.row.name ?? "…"), h("button.scope-x", { type: "button", title: "Look at the whole scan", onclick: () => setFocus(0) }, sf("xmark", 8, "bold")));
  };
  on("focus", render);
  on("tree", render);
  render();
  return el;
}

export function viewHead(title: string, lede: string, ...controls: (HTMLElement | null)[]) {
  return h("header.view-head", null,
    h("div.vh-text", null, h("h2", null, title, " ", scopeChip()), h("p", null, lede)),
    h("div.vh-controls", null, ...controls),
  );
}

export function seg<T extends string | number>(label: string, opts: [T, string][], value: T, onChange: (v: T) => void) {
  const el = h("div.mini-seg", { role: "radiogroup", "aria-label": label });
  for (const [v, text] of opts) {
    const b = h("button", { type: "button", role: "radio", "aria-checked": String(v === value) }, text);
    b.classList.toggle("on", v === value);
    b.onclick = () => {
      el.querySelectorAll("button").forEach((x) => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-checked", String(x === b));
      });
      onChange(v);
    };
    el.append(b);
  }
  return el;
}

export function emptyNoScan(_host?: HTMLElement) {
  return h("div.empty", null, sf("chart.pie", 28), h("p", null, "Nothing scanned yet."), h("p.hint", null, "Choose a disk or folder from Locations in the sidebar."));
}
