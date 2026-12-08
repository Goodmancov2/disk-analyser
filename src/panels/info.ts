// Inspector › Item: everything about the selected file or folder, its biggest
// children, and the actions.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel, type ShellContext } from "../core/registry";
import { bytes, count, date, pct, sizeOf, symbolFor, kindOf, F } from "../core/format";
import { store, on, select, setFocus, nodeInfo, type Row } from "../core/store";
import { reveal, quickLook, copyPath, rescan, trash } from "../core/actions";

let host: HTMLElement;
let ctx: ShellContext;
let token = 0;

async function render() {
  const t = ++token;
  if (!store.tree || store.selected === null) {
    clear(host);
    host.append(h("div.empty.small", null, sf("info.circle", 22), h("p", null, store.tree ? "Select a file or folder." : "Nothing scanned yet.")));
    return;
  }
  const id = store.selected;
  const info = await nodeInfo(id);
  if (t !== token) return;
  if (!info) return;
  const r = info.row;
  const isDir = !!(r.flags & F.DIR);
  const kids = isDir && r.kids ? await api<{ rows: Row[] }>(`/api/children?id=${id}&limit=8`).catch(() => null) : null;
  if (t !== token) return;
  clear(host);
  const s = sizeOf(r);
  const kind = r.flags & F.OTHER_VOL ? "Another volume (not scanned)" : r.flags & F.PACKAGE ? "Package (shown as one item in Finder)" : isDir ? "Folder" : r.flags & F.SYMLINK ? "Symbolic link" : kindOf(r.name, r.flags).name.replace(/s$/, "");
  const notes: HTMLElement[] = [];
  if (r.flags & F.ERROR) notes.push(h("p.note.warn", null, sf("lock.fill", 11), isDir ? " macOS didn't let the app read this folder, so its size isn't counted. Full Disk Access usually fixes this." : " This item couldn't be read."));
  if (r.flags & F.HARDLINK) notes.push(h("p.note", null, sf("link", 11), " Another hard link to this file was already counted, so it adds nothing here."));
  if (r.flags & F.OTHER_VOL) notes.push(h("p.note", null, sf("externaldrive", 11), " A different volume or firmlink is mounted here. Scan it separately."));
  if (r.flags & F.EXCLUDED) notes.push(h("p.note", null, sf("eye.slash", 11), " Skipped by your exclusions in Settings."));
  host.append(
    h("div.insp", null,
      h("div.insp-hero", null,
        h("span.insp-icon", { style: `color:${isDir && !(r.flags & F.PACKAGE) ? "var(--k-folder)" : kindOf(r.name, r.flags).color}` }, sf(symbolFor(r), 34, "light")),
        h("div", null, h("h3", null, id === 0 ? store.tree.label : r.name), h("p.dim", null, kind)),
      ),
      h("div.insp-size", null, h("strong.num", null, bytes(s)), info.parent ? h("span.dim", null, `${pct(s, sizeOf(info.parent))} of ${info.parent.id === 0 ? store.tree.label : info.parent.name}`) : null),
      h("code.insp-path", { title: info.path }, info.path),
      ...notes,
      h("dl.kv", null,
        h("dt", null, "On disk"), h("dd.num", null, bytes(r.alloc)),
        h("dt", null, "File size"), h("dd.num", null, bytes(r.size)),
        h("dt", null, "Of the scan"), h("dd.num", null, pct(s, sizeOf(store.tree))),
        isDir ? h("dt", null, "Contains") : null, isDir ? h("dd", null, `${count(r.files)} files, ${count(r.dirs)} folders`) : null,
        h("dt", null, isDir ? "Newest change" : "Modified"), h("dd", null, date(r.mtime)),
      ),
      kids && kids.rows.length
        ? h("div.insp-kids", null,
            h("h4", null, "Biggest inside"),
            ...kids.rows.map((k) =>
              h("button.kid", { type: "button", onclick: () => select(k.id, "inspector"), title: k.name },
                h("span.kid-icon", { style: `color:${k.flags & F.DIR && !(k.flags & F.PACKAGE) ? "var(--k-folder)" : kindOf(k.name, k.flags).color}` }, sf(symbolFor(k), 12)),
                h("span.kid-name", null, k.name),
                h("span.kid-bar", null, h("i", { style: `width:${s ? ((sizeOf(k) / s) * 100).toFixed(1) : 0}%` })),
                h("span.num", null, bytes(sizeOf(k))),
              ),
            ),
          )
        : null,
      h("div.insp-actions", null,
        h("button.btn", { type: "button", onclick: () => reveal(id) }, sf("folder", 12), "Reveal in Finder"),
        h("button.btn", { type: "button", onclick: () => quickLook(id) }, sf("eye", 12), "Quick Look"),
        h("button.btn", { type: "button", onclick: () => copyPath(id) }, sf("doc.on.doc", 12), "Copy Path"),
        isDir ? h("button.btn", { type: "button", onclick: () => (setFocus(id), ctx.showPanel("map")) }, sf("square.grid.2x2", 12), "Show in Map") : null,
        isDir ? h("button.btn", { type: "button", onclick: () => rescan(id) }, sf("arrow.clockwise", 12), "Rescan") : null,
        id !== 0 ? h("button.btn.danger-soft", { type: "button", onclick: () => trash([{ ...r, path: info.path }]) }, sf("trash", 12), "Move to Trash…") : null,
      ),
    ),
  );
}

registerPanel({
  id: "info",
  title: "Item",
  symbol: "info.circle",
  placement: "inspector",
  order: 10,
  mount(el, c) {
    host = el;
    ctx = c;
    host.classList.add("insp-host");
    on("select", render);
    on("rev", render);
    on("tree", render);
    on("settings", render);
    render();
  },
});
