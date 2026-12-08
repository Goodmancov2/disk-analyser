// A list of files (largest, old, of a type, duplicates) with checkboxes, a running
// total of what's ticked, and Reveal / Move to Trash for the ticked items.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { bytes, date, sizeOf, symbolFor, kindOf, middleEllipsis, sizeLabel } from "../core/format";
import { store, select, on, type Row } from "../core/store";
import { itemMenu, reveal, trash, quickLook } from "../core/actions";
import { contextMenu } from "../core/ui";

export class FileList {
  el: HTMLElement;
  body: HTMLElement;
  bar: HTMLElement;
  rows: Row[] = [];
  checked = new Set<number>();
  groups: { title: string; sub?: string; rows: Row[] }[] | null = null;
  onChange?: () => void;

  constructor(private opts: { empty: string; showPath?: boolean } = { empty: "Nothing here" }) {
    this.body = h("div.flist-body", { tabindex: "0", role: "grid" });
    this.bar = h("div.flist-bar");
    this.el = h("div.flist.table.rb", null,
      h("div.thead.flist-head", null, h("span.c-check"), h("span.c-name", null, "Name"), h("span.c-size", null, sizeLabel()), h("span.c-date", null, "Modified")),
      this.body,
      this.bar,
    );
    on("select", () => this.markSelected());
    on("settings", () => this.render());
    this.body.addEventListener("keydown", (e) => this.key(e));
  }

  set(rows: Row[]) {
    this.groups = null;
    this.rows = rows;
    this.checked = new Set([...this.checked].filter((id) => rows.some((r) => r.id === id)));
    this.render();
  }

  setGroups(groups: { title: string; sub?: string; rows: Row[] }[]) {
    this.groups = groups;
    this.rows = groups.flatMap((g) => g.rows);
    this.checked = new Set([...this.checked].filter((id) => this.rows.some((r) => r.id === id)));
    this.render();
  }

  render() {
    clear(this.body);
    (this.el.querySelector(".flist-head .c-size") as HTMLElement).textContent = sizeLabel();
    if (!this.rows.length) {
      this.body.append(h("div.flist-empty", null, this.opts.empty));
      this.renderBar();
      return;
    }
    const total = this.rows.reduce((s, r) => s + sizeOf(r), 0) || 1;
    const max = Math.max(...this.rows.map(sizeOf)) || 1;
    if (this.groups) {
      for (const g of this.groups) {
        this.body.append(h("div.flist-group", null, h("strong", null, g.title), g.sub ? h("span.dim", null, g.sub) : null));
        for (const r of g.rows) this.body.append(this.row(r, max, total));
      }
    } else for (const r of this.rows) this.body.append(this.row(r, max, total));
    this.markSelected();
    this.renderBar();
  }

  private row(r: Row, max: number, _total: number) {
    const cb = h("input", { type: "checkbox", "aria-label": `Select ${r.name}` }) as HTMLInputElement;
    cb.checked = this.checked.has(r.id);
    cb.addEventListener("change", () => {
      if (cb.checked) this.checked.add(r.id);
      else this.checked.delete(r.id);
      this.renderBar();
    });
    const dir = r.path ? r.path.slice(0, r.path.length - r.name.length - 1) : "";
    const el = h("div.frow", { "data-id": r.id, role: "row" },
      h("label.c-check", null, cb),
      h("div.c-name", null,
        h("span.ficon", { style: `color:${kindOf(r.name, r.flags).color}` }, sf(symbolFor(r), 15)),
        h("span.fnames", null, h("span.nm", null, r.name), this.opts.showPath !== false && dir ? h("small.fpath", { title: dir }, middleEllipsis(prettyPath(dir), 90)) : null),
      ),
      h("div.c-size", null, h("span.num", null, bytes(sizeOf(r))), h("span.sbar", null, h("i", { style: `width:${((sizeOf(r) / max) * 100).toFixed(1)}%` }))),
      h("div.c-date", null, date(r.mtime)),
    );
    el.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest(".c-check")) return;
      select(r.id, "list");
      this.body.focus({ preventScroll: true });
    });
    el.addEventListener("dblclick", () => quickLook(r.id));
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      select(r.id, "list");
      contextMenu(e.clientX, e.clientY, itemMenu(r, [{ label: this.checked.has(r.id) ? "Untick" : "Tick", symbol: "checkmark.square", run: () => this.tick(r.id) }]));
    });
    return el;
  }

  tick(id: number, on?: boolean) {
    const want = on ?? !this.checked.has(id);
    if (want) this.checked.add(id);
    else this.checked.delete(id);
    const cb = this.body.querySelector<HTMLInputElement>(`.frow[data-id="${id}"] input`);
    if (cb) cb.checked = want;
    this.renderBar();
  }

  private markSelected() {
    this.body.querySelectorAll<HTMLElement>(".frow").forEach((el) => el.classList.toggle("selected", Number(el.dataset.id) === store.selected));
  }

  private key(e: KeyboardEvent) {
    const i = this.rows.findIndex((r) => r.id === store.selected);
    const go = (j: number) => {
      const r = this.rows[Math.max(0, Math.min(this.rows.length - 1, j))];
      if (!r) return;
      select(r.id, "list");
      this.body.querySelector(`.frow[data-id="${r.id}"]`)?.scrollIntoView({ block: "nearest" });
    };
    const r = this.rows[i];
    const meta = e.metaKey || e.ctrlKey;
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === " " && r) quickLook(r.id);
    else if (e.key === "Enter" && r) this.tick(r.id);
    else if (meta && e.key === "Backspace" && r) this.trashRows(this.checked.size ? undefined : [r]);
    else if (meta && e.key.toLowerCase() === "r" && r) reveal(r.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private async trashRows(rows?: Row[]) {
    const list = rows ?? this.rows.filter((r) => this.checked.has(r.id));
    if (await trash(list)) {
      for (const r of list) this.checked.delete(r.id);
      this.onChange?.();
    }
  }

  private renderBar() {
    clear(this.bar);
    const sel = this.rows.filter((r) => this.checked.has(r.id));
    const total = sel.reduce((s, r) => s + sizeOf(r), 0);
    const all = h("button.btn.ghost", { type: "button", disabled: !this.rows.length }, this.checked.size === this.rows.length && this.rows.length ? "Untick All" : "Tick All") as HTMLButtonElement;
    all.onclick = () => {
      const on = !(this.checked.size === this.rows.length);
      for (const r of this.rows) this.tick(r.id, on);
    };
    const rv = h("button.btn", { type: "button", disabled: sel.length !== 1 }, sf("folder", 12), "Reveal") as HTMLButtonElement;
    rv.onclick = () => sel[0] && reveal(sel[0].id);
    const tr = h("button.btn.danger-soft", { type: "button", disabled: !sel.length }, sf("trash", 12), "Move to Trash…") as HTMLButtonElement;
    tr.onclick = () => this.trashRows();
    this.bar.append(
      all,
      h("span.flist-sum", null, sel.length ? `${sel.length} ticked · ${bytes(total)}` : `${this.rows.length.toLocaleString()} items`),
      h("div.spacer"),
      rv,
      tr,
    );
  }
}

/** Shorter paths for display: drop the Data-volume prefix and show home as ~. */
export function prettyPath(p: string) {
  return p.replace(/^\/System\/Volumes\/Data(?=\/)/, "").replace(/^\/Users\/[^/]+/, "~");
}
