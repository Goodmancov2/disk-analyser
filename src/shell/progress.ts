// The live scan card: big counters that tick up on springs, the folder being read,
// and Stop. Sits over whichever view is showing.
import { h } from "../core/dom";
import { sf } from "../core/sf";
import { bytes, duration, middleEllipsis } from "../core/format";
import { store, on, cancelJob } from "../core/store";
import { Spring, SPRING_SOFT, animate } from "../core/spring";

export function mountProgress(root: HTMLElement) {
  const items = h("strong.num");
  const size = h("strong.num");
  const rate = h("span.dim");
  const cur = h("code.prog-path");
  const title = h("h2");
  const card = h("div.prog-card.glass-strong.rb", { role: "status", "aria-live": "polite" },
    h("div.prog-ring", null, h("div.ring-spin"), sf("internaldrive", 22)),
    title,
    h("div.prog-nums", null, h("div", null, items, h("small", null, "items")), h("div", null, size, h("small", null, "found"))),
    cur,
    h("div.prog-foot", null, rate, h("button.btn", { type: "button", onclick: () => cancelJob() }, "Stop")),
  );
  const el = h("div.prog", { hidden: true }, card);
  root.append(el);
  const sItems = new Spring(0, SPRING_SOFT);
  const sBytes = new Spring(0, SPRING_SOFT);
  let running = false;
  const loop = () => {
    if (running) return;
    running = true;
    animate((dt) => {
      const a = sItems.step(dt);
      const m = sBytes.step(dt) || a;
      items.textContent = Math.max(0, Math.round(sItems.value)).toLocaleString();
      size.textContent = bytes(Math.max(0, sBytes.value));
      running = m || !el.hidden;
      return running;
    });
  };
  on("job", () => {
    const j = store.job;
    const show = !!j?.running && j.kind === "scan";
    if (show && el.hidden) {
      sItems.value = sItems.target = 0;
      sBytes.value = sBytes.target = 0;
      requestAnimationFrame(() => el.classList.add("in"));
    }
    if (!show) el.classList.remove("in");
    el.hidden = !show;
    if (!show || !j) return;
    const name = store.volumes.find((v) => v.scan_path === j.target)?.name ?? j.target.split("/").pop() ?? j.target;
    title.textContent = j.cancelled ? "Stopping…" : `Scanning ${name}`;
    sItems.target = j.files + j.dirs;
    sBytes.target = j.bytes;
    cur.textContent = middleEllipsis(j.current.replace(/^\/System\/Volumes\/Data/, ""), 64);
    cur.title = j.current;
    const r = j.elapsed > 0.5 ? Math.round((j.files + j.dirs) / j.elapsed) : 0;
    rate.textContent = `${duration(j.elapsed)}${r ? ` · ${r.toLocaleString()} items/s` : ""}`;
    loop();
  });
}
