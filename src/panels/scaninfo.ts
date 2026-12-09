// Inspector › Scan: what was scanned, how it compares with the volume, and what
// couldn't be read (with how to grant Full Disk Access).
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { command, isTauri, api } from "../core/api";
import { registerPanel, type ShellContext } from "../core/registry";
import { bytes, count, duration, pct, sizeOf } from "../core/format";
import { store, on } from "../core/store";

let host: HTMLElement;
let ctx: ShellContext;

function render() {
  clear(host);
  const t = store.tree;
  if (!t) {
    host.append(h("div.empty.small", null, sf("magnifyingglass", 22), h("p", null, "Nothing scanned yet.")));
    return;
  }
  const v = store.volume;
  const scanned = t.alloc;
  const parts: (HTMLElement | null)[] = [];
  parts.push(
    h("div.insp-hero", null, sf(v?.root ? "internaldrive" : v ? "externaldrive" : "folder", 30, "light"), h("div", null, h("h3", null, t.label), h("p.dim.insp-mono", null, t.path))),
    h("dl.kv", null,
      h("dt", null, "Size on disk"), h("dd.num", null, bytes(t.alloc)),
      h("dt", null, "File size"), h("dd.num", null, bytes(t.size)),
      h("dt", null, "Files"), h("dd.num", null, count(t.files)),
      h("dt", null, "Folders"), h("dd.num", null, count(t.dirs)),
      h("dt", null, "Scan took"), h("dd", null, `${duration(t.seconds)}${t.cancelled ? " (stopped early)" : ""}`),
    ),
  );
  if (v && (t.path === v.scan_path || t.path === v.mount)) {
    const other = Math.max(0, v.used - scanned - (v.purgeable ?? 0));
    const w = (x: number) => `${Math.max(0, (x / v.total) * 100).toFixed(2)}%`;
    parts.push(
      h("h4", null, `${v.name} capacity`),
      h("div.disk-bar", null, h("i.scanned", { style: `width:${w(Math.min(scanned, v.used))}` }), h("i.other", { style: `width:${w(other)}` }), h("i.purge", { style: `width:${w(v.purgeable ?? 0)}` })),
      h("dl.disk-kv", null,
        h("dt", null, h("i.sw.scanned")), h("dd", null, h("span.num", null, bytes(scanned)), " in this scan"),
        h("dt", null, h("i.sw.other")), h("dd", null, h("span.num", null, bytes(other)), " not in this scan"),
        v.purgeable ? h("dt", null, h("i.sw.purge")) : null, v.purgeable ? h("dd", null, h("span.num", null, bytes(v.purgeable)), " purgeable") : null,
        h("dt", null, h("i.sw.free")), h("dd", null, h("span.num", null, bytes(v.free)), " free of ", bytes(v.total)),
      ),
      h("p.note", null, v.root
        ? "“Not in this scan” is the sealed macOS system volume, local Time Machine snapshots, virtual memory, other APFS volumes in the same container and anything that couldn't be read."
        : "“Not in this scan” is file-system overhead, snapshots and anything that couldn't be read."),
      h("button.btn.small", { type: "button", onclick: () => ctx.showPanel("space") }, sf("chart.bar.xaxis", 11), "See the Whole Disk"),
    );
  }
  if (t.errors) {
    parts.push(
      h("h4", null, sf("lock.fill", 11), ` ${count(t.errors)} items couldn't be read`),
      h("p.note", null, store.fullDiskAccess
        ? "These are protected by macOS even with Full Disk Access (for example other users' files or system databases)."
        : "macOS protects some folders (Mail, Messages, Safari, other apps' data). To measure them, give Disk Analyser Full Disk Access, then quit, reopen and rescan."),
      store.fullDiskAccess ? null : h("button.btn", { type: "button", onclick: () => (isTauri ? command("open_privacy_settings") : ctx.openSettings("privacy")) }, sf("hand.raised", 12), "Open Full Disk Access Settings…"),
      h("details.errs", null, h("summary", null, "Show the folders"), h("ul", null, ...t.error_samples.slice(0, 200).map((e) => h("li", null, e)))),
    );
  }
  if (t.other_volumes) parts.push(h("p.note", null, sf("externaldrive", 11), ` ${t.other_volumes} mount points or firmlinks into other volumes were not entered.`));
  if (t.hardlinks) parts.push(h("p.note", null, sf("link", 11), ` ${count(t.hardlinks)} extra hard links were counted once.`));
  parts.push(h("p.note.dim", null, `Showing sizes as ${sizeOf({ alloc: 1, size: 0 }) ? "size on disk" : "file size"}; scanned ${pct(scanned, v?.used ?? scanned)} of the space used on this volume.`));
  host.append(h("div.insp", null, ...parts));
}

registerPanel({
  id: "scaninfo",
  title: "Scan",
  symbol: "internaldrive",
  placement: "inspector",
  order: 20,
  mount(el, c) {
    host = el;
    ctx = c;
    host.classList.add("insp-host");
    for (const ev of ["tree", "rev", "volumes", "settings"]) on(ev, render);
    api<{ full_disk_access: boolean }>("/api/system").then((s) => {
      store.fullDiskAccess = s.full_disk_access;
      render();
    });
    render();
  },
});
