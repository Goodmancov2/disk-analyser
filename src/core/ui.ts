// Small native-feeling UI pieces: context menus and confirmation sheets.
import { h, clear } from "./dom";
import { sf } from "./sf";

export interface MenuItem {
  label: string;
  symbol?: string;
  keys?: string;
  danger?: boolean;
  disabled?: boolean;
  run?: () => void;
}
type MenuEntry = MenuItem | "-";

let menuEl: HTMLElement | null = null;
export function closeMenu() {
  menuEl?.remove();
  menuEl = null;
}
addEventListener("pointerdown", (e) => {
  if (menuEl && !menuEl.contains(e.target as Node)) closeMenu();
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});
addEventListener("blur", closeMenu);

export function contextMenu(x: number, y: number, items: MenuEntry[]) {
  closeMenu();
  const m = h("div.menu.glass-strong", { role: "menu" });
  for (const it of items) {
    if (it === "-") {
      m.append(h("div.menu-sep"));
      continue;
    }
    const b = h(
      "button.menu-item",
      { type: "button", role: "menuitem", disabled: it.disabled, "data-danger": it.danger ? "true" : null },
      it.symbol ? sf(it.symbol, 13) : h("span.menu-gap"),
      h("span.label", null, it.label),
      it.keys ? h("kbd", null, it.keys) : null,
    );
    b.addEventListener("click", () => {
      closeMenu();
      it.run?.();
    });
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(6, Math.min(x, innerWidth - r.width - 6))}px`;
  m.style.top = `${Math.max(6, Math.min(y, innerHeight - r.height - 6))}px`;
  requestAnimationFrame(() => m.classList.add("in"));
  menuEl = m;
}

/** A modal sheet with Cancel and a confirm button. Resolves true on confirm, "other" for the extra choice. */
export function confirmSheet(opts: { title: string; body: (Node | string)[]; confirm: string; danger?: boolean; symbol?: string; other?: string }): Promise<boolean | "other"> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean | "other") => {
      if (done) return;
      done = true;
      removeEventListener("keydown", key, true);
      overlay.classList.remove("in");
      setTimeout(() => overlay.remove(), 220);
      resolve(v);
    };
    const cancel = h("button.btn", { type: "button" }, "Cancel") as HTMLButtonElement;
    const ok = h(`button.btn.${opts.danger ? "danger" : "primary"}`, { type: "button" }, opts.confirm) as HTMLButtonElement;
    cancel.onclick = () => finish(false);
    ok.onclick = () => finish(true);
    const overlay = h(
      "div.overlay",
      { onclick: (e: Event) => e.target === overlay && finish(false) },
      h(
        "div.sheet.glass-strong.rb",
        { role: "alertdialog", "aria-modal": "true", "aria-label": opts.title },
        opts.symbol ? h("div.sheet-icon", { "data-danger": opts.danger ? "true" : null }, sf(opts.symbol, 30)) : null,
        h("h2.sheet-title", null, opts.title),
        h("div.sheet-body", null, ...opts.body),
        h("div.sheet-actions", null, cancel, opts.other ? h("button.btn", { type: "button", onclick: () => finish("other") }, opts.other) : null, ok),
      ),
    );
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };
    addEventListener("keydown", key, true);
    document.body.append(overlay);
    requestAnimationFrame(() => {
      overlay.classList.add("in");
      cancel.focus(); // the safe choice is the default
    });
  });
}

let toastHost: HTMLElement | null = null;
export function setToastHost(el: HTMLElement) {
  toastHost = el;
}
export function toast(message: string, tone: "info" | "warn" | "error" = "info") {
  if (!toastHost) return;
  const t = h("div.toast.glass", { role: "status", "data-tone": tone }, sf(tone === "info" ? "checkmark.circle" : "exclamationmark.triangle", 13), h("span", null, message));
  toastHost.append(t);
  requestAnimationFrame(() => t.classList.add("in"));
  setTimeout(() => {
    t.classList.remove("in");
    setTimeout(() => t.remove(), 400);
  }, 4200);
}

export { clear };
