// Status bar: live scan progress, or a summary of the finished scan.
import { h, clear } from "../core/dom";
import { bytes, compact, duration, sizeOf } from "../core/format";
import { store, on, cancelJob } from "../core/store";
import { update } from "../core/update";
import type { ShellContext } from "../core/registry";

export function mountStatusBar(el: HTMLElement, ctx: ShellContext) {
  let version = "";
  const render = () => {
    clear(el);
    const j = store.job;
    const t = store.tree;
    if (j?.running) {
      const what = j.kind === "dups" ? "Finding duplicates" : j.kind === "rescan" ? "Rescanning" : "Scanning";
      const nums =
        j.kind === "dups"
          ? j.to_hash
            ? `${Math.round((j.hashed / j.to_hash) * 100)} % hashed`
            : `${compact(j.dirs)} of ${compact(j.files)} checked`
          : `${compact(j.files + j.dirs)} items · ${bytes(j.bytes)}`;
      el.append(
        h("span.sb-item", null, h("i.dot", { "data-s": "pending" }), `${what}…`),
        h("span.sb-item", null, h("span.num", null, nums)),
        h("span.sb-item.sb-dim", null, duration(j.elapsed)),
        h("button.sb-item.sb-stop", { type: "button", onclick: () => cancelJob(), title: "Stop (Esc)" }, "Stop"),
      );
      return;
    }
    if (!t) {
      el.append(h("span.sb-item", null, h("i.dot", { "data-s": "off" }), "Nothing scanned yet"));
    } else {
      el.append(
        h("span.sb-item", null, h("i.dot", { "data-s": t.cancelled ? "partial" : "up" }), t.cancelled ? "Stopped early" : "Scanned"),
        h("span.sb-item", null, h("span.num", null, bytes(sizeOf(t))), ` in ${compact(t.files)} files`),
        h("span.sb-item.sb-dim.sb-time", null, duration(t.seconds)),
      );
      if (t.errors)
        el.append(
          h("button.sb-item.sb-warn", { type: "button", title: "Some folders couldn't be read — see the Scan inspector", onclick: () => ctx.showInspector("scaninfo") },
            h("i.dot", { "data-s": "partial" }), `${t.errors.toLocaleString()} unreadable`),
        );
    }
    if (update.found) el.append(h("button.sb-item.sb-update", { type: "button", onclick: () => ctx.openSettings("updates") }, `Update to ${update.found.version}`));
    if (version) el.append(h("span.sb-item.version", null, `v${version}`));
  };
  on("job", render);
  on("tree", render);
  on("rev", render);
  on("settings", render);
  on("update", render);
  on("version", (v: string) => {
    version = v;
    render();
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && store.job?.running && !document.querySelector(".overlay")) cancelJob();
  });
  render();
}
