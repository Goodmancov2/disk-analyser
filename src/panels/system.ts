// System information: this Mac, live CPU and memory, and every disk. Each figure
// shows where it came from (sysctl key, system_profiler, statfs, …).
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel } from "../core/registry";
import { bytes, duration, pct } from "../core/format";
import { store, on, refreshVolumes, startScan } from "../core/store";

interface Fig<T = any> {
  value: T;
  source: string;
}
interface Hardware {
  [k: string]: Fig;
}
interface Live {
  cpu: Fig<number>;
  per_core: number[];
  load: Fig<number[] | null>;
  uptime: Fig<number | null>;
  memory: { total: number; used: number; app: number; wired: number; compressed: number; cached: number; free: number; source: string };
  swap: { total: number; used: number; source: string } | null;
}

let host: HTMLElement;
let visible = false;
let timer = 0;
const history: number[] = [];
let hw: Hardware | null = null;
let liveEls: { cpuNum: HTMLElement; spark: HTMLCanvasElement; cores: HTMLElement; mem: HTMLElement; uptime: HTMLElement; load: HTMLElement } | null = null;

const src = (s: string) => h("small.src", { title: `Source: ${s}` }, s);

function kv(label: string, f: Fig | undefined, fmt: (v: any) => string = (v) => String(v ?? "—")) {
  return [h("dt", null, label), h("dd", null, h("span", null, f && f.value !== null && f.value !== undefined ? fmt(f.value) : "—"), f ? src(f.source) : null)];
}

async function build() {
  clear(host);
  hw ??= await api<Hardware>("/api/hardware").catch(() => null);
  const head = h("header.view-head", null, h("div.vh-text", null, h("h2", null, "System"), h("p", null, "This Mac, live load, and every disk. Small print under each figure says where it came from.")));
  const mac = h("section.card.rb.sys-mac", null,
    h("div.mac-hero", null, sf(macSymbol(String(hw?.model?.value ?? "")), 40, "light"), h("div", null, h("h3", null, hw?.model?.value ?? "Mac"), h("p.dim", null, hw?.chip?.value ?? ""))),
    h("dl.kv.sys-kv", null,
      ...kv("Chip", hw?.chip),
      ...kv("Cores", hw?.cores, (v) => {
        const p = hw?.p_cores?.value, e = hw?.e_cores?.value;
        return p && e ? `${v} (${p} performance, ${e} efficiency)` : String(v);
      }),
      ...kv("Memory", hw?.memory, (v) => ram(v)),
      ...kv("macOS", hw?.os),
      ...kv("Build", hw?.build),
      ...kv("Kernel", hw?.kernel),
      ...kv("Model ID", hw?.model_id),
    ),
  );
  // Live
  const cpuNum = h("strong.big-num.num", null, "—");
  const spark = h("canvas.spark") as HTMLCanvasElement;
  const cores = h("div.cores");
  const mem = h("div.mem");
  const uptime = h("dd");
  const load = h("dd");
  liveEls = { cpuNum, spark, cores, mem, uptime, load };
  const cpu = h("section.card.rb.sys-cpu", null,
    h("h3", null, "CPU"),
    h("div.cpu-top", null, cpuNum, h("span.dim", null, "in use")),
    spark,
    cores,
    h("dl.kv", null, h("dt", null, "Uptime"), uptime, h("dt", null, "Load average"), load),
    src("host_processor_info via the sysinfo crate, sampled every second"),
  );
  const memory = h("section.card.rb.sys-mem", null, h("h3", null, "Memory"), mem);
  const disks = h("section.card.rb.sys-disks", null, h("h3", null, "Disks"), ...store.volumes.map(diskRow), src(store.volumes[0]?.source ?? "getmntinfo(3)"));
  host.append(head, h("div.sys-grid", null, mac, cpu, memory, disks));
  tick();
}

/** Memory is sold in binary gigabytes: 17,179,869,184 bytes is "16 GB". */
function ram(n: number) {
  return `${Math.round(n / 2 ** 30)} GB`;
}

function macSymbol(m: string) {
  if (/mini/i.test(m)) return "macmini";
  if (/MacBook/i.test(m)) return "laptopcomputer";
  if (/Studio/i.test(m)) return "macstudio";
  if (/Mac Pro/i.test(m)) return "macpro.gen3";
  return "desktopcomputer";
}

function diskRow(v: (typeof store.volumes)[number]) {
  const used = v.total ? (v.used / v.total) * 100 : 0;
  const purge = v.purgeable && v.total ? (v.purgeable / v.total) * 100 : 0;
  return h("div.disk", null,
    h("div.disk-head", null, sf(v.root ? "internaldrive" : "externaldrive", 18), h("div", null, h("strong", null, v.name), h("small.dim", null, `${v.mount} · ${v.fs.toUpperCase()}${v.readonly && !v.root ? " · read-only" : ""}${v.internal === false ? " · external" : ""}`)),
      h("button.btn.ghost.small", { type: "button", onclick: () => startScan(v.scan_path, v.name), title: `Scan ${v.name}` }, "Scan")),
    h("div.disk-bar", { role: "img", "aria-label": `${v.name}: ${pct(v.used, v.total)} used` },
      h("i.used", { style: `width:${(used - purge).toFixed(2)}%` }), h("i.purge", { style: `width:${purge.toFixed(2)}%` })),
    h("dl.disk-kv", null,
      h("dt", null, h("i.sw.used")), h("dd", null, h("span.num", null, bytes(v.used)), " used"),
      v.purgeable ? h("dt", null, h("i.sw.purge")) : null, v.purgeable ? h("dd", null, h("span.num", null, bytes(v.purgeable)), " purgeable") : null,
      h("dt", null, h("i.sw.free")), h("dd", null, h("span.num", null, bytes(v.free)), " free"),
      h("dt", null, ""), h("dd.dim", null, `${bytes(v.total)} capacity`),
    ),
  );
}

function memRow(label: string, value: number, total: number, cls: string) {
  return h("div.mem-row", null, h("i", { class: `sw ${cls}` }), h("span", null, label), h("span.num", null, bytes(value)), h("small.dim", null, pct(value, total)));
}

async function tick() {
  clearTimeout(timer);
  if (!visible || !liveEls) return;
  const l = await api<Live>("/api/live").catch(() => null);
  if (l && liveEls) {
    history.push(l.cpu.value);
    if (history.length > 60) history.shift();
    liveEls.cpuNum.textContent = `${Math.round(l.cpu.value)} %`;
    drawSpark(liveEls.spark);
    clear(liveEls.cores);
    for (const c of l.per_core) liveEls.cores.append(h("i", { style: `--v:${Math.min(100, c).toFixed(0)}%`, title: `${Math.round(c)} %` }));
    liveEls.uptime.textContent = l.uptime.value ? duration(l.uptime.value) : "—";
    liveEls.load.textContent = l.load.value ? l.load.value.map((x) => x.toFixed(2)).join("  ") : "—";
    const m = l.memory;
    clear(liveEls.mem);
    liveEls.mem.append(...([
      h("div.cpu-top", null, h("strong.big-num.num", null, bytes(m.used, 1)), h("span.dim", null, `used of ${ram(m.total)}`)),
      h("div.mem-bar", null,
        h("i.m-app", { style: `width:${((m.app / m.total) * 100).toFixed(2)}%` }),
        h("i.wired", { style: `width:${((m.wired / m.total) * 100).toFixed(2)}%` }),
        h("i.comp", { style: `width:${((m.compressed / m.total) * 100).toFixed(2)}%` }),
        h("i.cached", { style: `width:${((m.cached / m.total) * 100).toFixed(2)}%` }),
      ),
      memRow("App memory", m.app, m.total, "m-app"),
      memRow("Wired", m.wired, m.total, "wired"),
      memRow("Compressed", m.compressed, m.total, "comp"),
      memRow("Cached files", m.cached, m.total, "cached"),
      l.swap ? h("div.mem-row", null, h("i.sw"), h("span", null, "Swap used"), h("span.num", null, bytes(l.swap.used)), h("small.dim", null, `of ${bytes(l.swap.total)}`)) : null,
      src(m.source),
      l.swap ? src(l.swap.source) : null,
    ].filter(Boolean) as Node[]));
  }
  timer = window.setTimeout(tick, 1000);
}

function drawSpark(c: HTMLCanvasElement) {
  const w = c.clientWidth, hh = c.clientHeight;
  const dpr = devicePixelRatio || 1;
  if (c.width !== w * dpr) {
    c.width = w * dpr;
    c.height = hh * dpr;
  }
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hh);
  const cs = getComputedStyle(c);
  const accent = cs.getPropertyValue("--accent").trim() || "#007aff";
  const n = 60;
  const x = (i: number) => (i / (n - 1)) * w;
  const y = (v: number) => hh - 2 - (Math.min(100, v) / 100) * (hh - 4);
  const off = n - history.length;
  g.beginPath();
  history.forEach((v, i) => (i ? g.lineTo(x(i + off), y(v)) : g.moveTo(x(i + off), y(v))));
  g.strokeStyle = accent;
  g.lineWidth = 1.5;
  g.lineJoin = "round";
  g.stroke();
  g.lineTo(x(n - 1), hh);
  g.lineTo(x(off), hh);
  g.closePath();
  g.globalAlpha = 0.14;
  g.fillStyle = accent;
  g.fill();
  g.globalAlpha = 1;
}

registerPanel({
  id: "system",
  title: "System",
  symbol: "cpu",
  placement: "main",
  order: 70,
  shortcut: "7",
  mount(el) {
    host = el;
    host.classList.add("view-host", "system-host");
    on("volumes", () => visible && build());
    on("settings", () => visible && build());
  },
  show() {
    visible = true;
    refreshVolumes();
    build();
  },
  hide() {
    visible = false;
    clearTimeout(timer);
  },
});
