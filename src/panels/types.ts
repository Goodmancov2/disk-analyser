// Space by kind of file: a stacked bar of categories, every extension ranked, and
// the biggest files of the extension you pick.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel } from "../core/registry";
import { bytes, count, kindOfExt, pct, KINDS } from "../core/format";
import { store, on, type Row } from "../core/store";
import { FileList } from "./filelist";
import { viewHead, emptyNoScan } from "./common";

interface Ext {
  ext: string;
  size: number;
  count: number;
}
let host: HTMLElement;
let list: FileList;
let visible = false;
let exts: Ext[] = [];
let pick: string | null = null;
let kindFilter: string | null = null;
let gen = 0;

async function load() {
  if (!visible) return;
  if (!store.tree) {
    clear(host);
    host.append(emptyNoScan(host));
    return;
  }
  const g = ++gen;
  exts = await api<Ext[]>(`/api/types?id=${store.focus}`).catch(() => []);
  if (g !== gen) return;
  if (pick !== null && !exts.some((e) => e.ext === pick)) pick = null;
  pick ??= exts[0]?.ext ?? null;
  render();
  loadFiles();
}

async function loadFiles() {
  if (pick === null) return list.set([]);
  list.set(await api<Row[]>(`/api/largest?id=${store.focus}&n=200&ext=${encodeURIComponent(pick)}`).catch(() => []));
}

function render() {
  clear(host);
  const total = exts.reduce((s, e) => s + e.size, 0) || 1;
  const byKind = new Map<string, { size: number; count: number }>();
  for (const e of exts) {
    const k = kindOfExt(e.ext).id;
    const v = byKind.get(k) ?? { size: 0, count: 0 };
    v.size += e.size;
    v.count += e.count;
    byKind.set(k, v);
  }
  const kinds = [...byKind].sort((a, b) => b[1].size - a[1].size);
  const bar = h("div.kind-bar", { role: "img", "aria-label": "Space by kind" },
    ...kinds.map(([k, v]) => h("i", { style: `flex:${v.size} 1 0;background:${KINDS[k].color}`, title: `${KINDS[k].name}: ${bytes(v.size)}` })),
  );
  const legend = h("div.kind-legend", null,
    ...kinds.map(([k, v]) =>
      h("button.kind-chip", { type: "button", "aria-pressed": String(kindFilter === k), onclick: () => ((kindFilter = kindFilter === k ? null : k), render()) },
        h("i", { style: `background:${KINDS[k].color}` }), h("span", null, KINDS[k].name), h("span.num", null, bytes(v.size)), h("small", null, pct(v.size, total))),
    ),
  );
  const shown = exts.filter((e) => !kindFilter || kindOfExt(e.ext).id === kindFilter);
  const max = Math.max(1, ...shown.map((e) => e.size));
  const table = h("div.ext-table.table.rb", null,
    h("div.thead", null, h("span", null, "Extension"), h("span.r", null, "Size"), h("span.r", null, "Files")),
    h("div.ext-body", null,
      ...shown.map((e) => {
        const k = kindOfExt(e.ext);
        const b = h("button.ext-row", { type: "button", "aria-pressed": String(e.ext === pick), onclick: () => ((pick = e.ext), table.querySelectorAll(".ext-row").forEach((x) => x.setAttribute("aria-pressed", String(x === b))), loadFiles()) },
          h("span.ext-name", null, h("span", { style: `color:${k.color}` }, sf(k.symbol, 13)), h("strong", null, e.ext ? `.${e.ext}` : "No extension"), h("small", null, k.name)),
          h("span.ext-size", null, h("span.num", null, bytes(e.size)), h("span.sbar", null, h("i", { style: `width:${((e.size / max) * 100).toFixed(1)}%;background:${k.color}` }))),
          h("span.num.r", null, count(e.count)),
        );
        return b;
      }),
    ),
  );
  host.append(
    viewHead("File Types", "Where the space goes by kind of file. Pick an extension to see its biggest files."),
    h("div.kinds", null, bar, legend),
    h("div.types-cols", null, table, list.el),
  );
}

registerPanel({
  id: "types",
  title: "File Types",
  symbol: "chart.bar.doc.horizontal",
  placement: "main",
  order: 40,
  shortcut: "4",
  mount(el) {
    host = el;
    host.classList.add("view-host", "types-host");
    list = new FileList({ empty: "Pick an extension." });
    list.onChange = load;
    for (const ev of ["tree", "rev", "focus", "settings"]) on(ev, () => load());
  },
  show() {
    visible = true;
    load();
  },
  hide() {
    visible = false;
  },
});
