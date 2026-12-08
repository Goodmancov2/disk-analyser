// Where the space goes, as a squarified treemap or a sunburst. Drawn on canvas so
// thousands of blocks stay smooth. Double-click (or click a ring) to zoom in; the
// zoom springs from the block you chose to the full view. Kept in sync with the tree.
import { h, clear } from "../core/dom";
import { sf } from "../core/sf";
import { api } from "../core/api";
import { registerPanel, type ShellContext } from "../core/registry";
import { bytes, kindOf, pct, KINDS, F } from "../core/format";
import { store, on, select, setFocus, nodeInfo, type Row } from "../core/store";
import { itemMenu, quickLook } from "../core/actions";
import { contextMenu } from "../core/ui";
import { Spring, SPRING_SOFT, animate, reducedMotion } from "../core/spring";
import { addShortcut } from "../core/shortcuts";

interface MNode {
  id: number;
  n: string;
  v: number;
  d: boolean;
  c?: MNode[];
}
interface Box {
  node: MNode;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  branch: number; // index of the top-level child it belongs to (colour)
  head: number; // label strip height for folders
}
interface Arc {
  node: MNode;
  a0: number;
  a1: number;
  depth: number;
  branch: number;
}
interface Layout {
  root: MNode;
  boxes: Box[];
  arcs: Arc[];
  byId: Map<number, Box | Arc>;
}

const BRANCH = ["--blue", "--orange", "--green", "--red", "--teal", "--yellow", "--mint", "--pink", "--brown", "--gray"];
const TAU = Math.PI * 2;
const RINGS = 6;

// ---------- squarified treemap ----------
function squarify(items: MNode[], x: number, y: number, w: number, h: number, total: number, out: (n: MNode, x: number, y: number, w: number, h: number) => void) {
  let i = 0;
  const scale = (w * h) / total;
  while (i < items.length && (w > 0.5 && h > 0.5)) {
    const short = Math.min(w, h);
    let row: MNode[] = [];
    let rowSum = 0;
    let worst = Infinity;
    while (i < items.length) {
      const a = items[i].v * scale;
      const s = rowSum + a;
      const mx = Math.max(row.length ? row[0].v * scale : a, a);
      const mn = Math.min(row.length ? row[row.length - 1].v * scale : a, a);
      const wst = Math.max((short * short * mx) / (s * s), (s * s) / (short * short * mn));
      if (row.length && wst > worst) break;
      row.push(items[i]);
      rowSum = s;
      worst = wst;
      i++;
    }
    const thick = rowSum / short;
    let off = 0;
    for (const n of row) {
      const len = (n.v * scale) / thick;
      if (w >= h) out(n, x, y + off, thick, len);
      else out(n, x + off, y, len, thick);
      off += len;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
  }
}

function layoutTreemap(root: MNode, W: number, H: number): Box[] {
  const boxes: Box[] = [];
  const place = (n: MNode, x: number, y: number, w: number, h: number, depth: number, branch: number) => {
    const head = n.d && depth > 0 && w > 44 && h > 34 ? 16 : 0;
    const b: Box = { node: n, x, y, w, h, depth, branch, head };
    boxes.push(b);
    const kids = (n.c ?? []).filter((c) => c.v > 0);
    if (!kids.length || w < 6 || h < 6) return;
    const pad = depth === 0 ? 0 : 2;
    const ix = x + pad, iy = y + head + (head ? 0 : pad), iw = w - pad * 2, ih = h - head - (head ? pad : pad * 2);
    if (iw < 3 || ih < 3) return;
    const sum = kids.reduce((s, c) => s + c.v, 0);
    // Space the children don't account for (files too small to list) stays empty.
    const total = Math.max(sum, n.v);
    squarify(kids, ix, iy, iw, ih, total, (c, cx, cy, cw, ch) => place(c, cx, cy, cw, ch, depth + 1, depth === 0 ? kids.indexOf(c) : branch));
  };
  place(root, 0, 0, W, H, 0, 0);
  return boxes;
}

function layoutSunburst(root: MNode): Arc[] {
  const arcs: Arc[] = [];
  const place = (n: MNode, a0: number, a1: number, depth: number, branch: number) => {
    arcs.push({ node: n, a0, a1, depth, branch });
    if (depth >= RINGS || !n.c) return;
    let a = a0;
    const span = a1 - a0;
    n.c.forEach((c, i) => {
      const s = (c.v / (n.v || 1)) * span;
      if (s > 0.002) place(c, a, a + s, depth + 1, depth === 0 ? i : branch);
      a += s;
    });
  };
  place(root, 0, TAU, 0, 0);
  return arcs;
}

// ---------- colours (resolved from CSS so light/dark and the accent follow the system) ----------
let palette: { branch: string[]; surface: string; label: string; label2: string; sep: string; accent: string; kinds: Record<string, string>; folder: string; dark: boolean } | null = null;
function colors() {
  if (palette) return palette;
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  const kinds: Record<string, string> = {};
  for (const k of Object.values(KINDS)) kinds[k.id] = v(`--k-${k.id}`);
  palette = {
    branch: BRANCH.map(v),
    surface: v("--surface"),
    label: v("--label"),
    label2: v("--label-2"),
    sep: v("--map-gap"),
    accent: v("--accent"),
    kinds,
    folder: v("--map-folder"),
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
  };
  return palette;
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => (palette = null));

function mix(c: string, with_: string, t: number) {
  return `color-mix(in srgb, ${c} ${Math.round((1 - t) * 100)}%, ${with_})`;
}
const colorCache = new Map<string, string>();
/** Canvas can't take color-mix(): resolve once through a 1×1 canvas. */
function resolve(css: string): string {
  let c = colorCache.get(css);
  if (c) return c;
  const el = document.createElement("i");
  el.style.color = css;
  document.body.append(el);
  c = getComputedStyle(el).color;
  el.remove();
  colorCache.set(css, c);
  return c;
}

class MapView {
  host: HTMLElement;
  ctx: ShellContext;
  canvas!: HTMLCanvasElement;
  g!: CanvasRenderingContext2D;
  tip!: HTMLElement;
  crumbs!: HTMLElement;
  center!: HTMLElement;
  legend!: HTMLElement;
  mode: "treemap" | "sunburst" = (localStorage.getItem("map.mode") as any) ?? "treemap";
  colorBy: "folder" | "kind" = (localStorage.getItem("map.color") as any) ?? "folder";
  W = 0;
  H = 0;
  dpr = 1;
  cur: Layout | null = null;
  old: Layout | null = null;
  // Zoom transition
  t = new Spring(1, SPRING_SOFT);
  from: { x: number; y: number; w: number; h: number; a0: number; a1: number; depth: number } | null = null;
  dir: "in" | "out" | "fade" = "fade";
  hover: Box | Arc | null = null;
  focusId = 0;
  loading = 0;
  visible = false;

  constructor(host: HTMLElement, ctx: ShellContext) {
    this.host = host;
    this.ctx = ctx;
    this.build();
    on("tree", () => this.go(0, "fade"));
    on("rev", () => this.go(this.focusId, "fade"));
    on("settings", () => {
      colorCache.clear();
      this.go(this.focusId, "fade");
    });
    on("focus", (id: number) => this.visible && id !== this.focusId && this.zoomTo(id));
    on("select", () => this.draw());
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      colorCache.clear();
      this.draw();
    });
  }

  private build() {
    const seg = (name: string, opts: [string, string, string][], cur: () => string, set: (v: string) => void) => {
      const el = h("div.mini-seg", { role: "radiogroup", "aria-label": name });
      for (const [v, label, sym] of opts) {
        const b = h("button", { type: "button", role: "radio", title: label }, sf(sym, 12), h("span", null, label));
        b.onclick = () => {
          set(v);
          el.querySelectorAll("button").forEach((x, i) => x.classList.toggle("on", opts[i][0] === cur()));
        };
        b.classList.toggle("on", v === cur());
        el.append(b);
      }
      return el;
    };
    this.crumbs = h("nav.crumbs", { "aria-label": "Zoom path" });
    const up = h("button.icon-btn", { type: "button", title: "Zoom out (⌘↑)", onclick: () => this.up() }, sf("arrow.up.left", 13));
    const head = h("div.map-head", null,
      up,
      this.crumbs,
      h("div.spacer"),
      seg("Colour by", [["folder", "Folders", "folder"], ["kind", "Kinds", "doc.on.doc"]], () => this.colorBy, (v) => {
        this.colorBy = v as any;
        localStorage.setItem("map.color", v);
        this.renderLegend();
        this.draw();
      }),
      seg("Chart", [["treemap", "Treemap", "square.grid.2x2"], ["sunburst", "Sunburst", "circle.circle"]], () => this.mode, (v) => {
        this.mode = v as any;
        localStorage.setItem("map.mode", v);
        this.hover = null;
        this.go(this.focusId, "fade");
      }),
    );
    this.canvas = h("canvas.map-canvas") as HTMLCanvasElement;
    this.g = this.canvas.getContext("2d")!;
    this.tip = h("div.map-tip.glass-strong", { hidden: true });
    this.center = h("div.sun-center", { hidden: true });
    this.legend = h("div.map-legend");
    const stage = h("div.map-stage.rb", null, this.canvas, this.center, this.tip);
    this.host.append(head, stage, this.legend);
    new ResizeObserver(() => this.resize()).observe(stage);
    this.canvas.addEventListener("pointermove", (e) => this.move(e));
    this.canvas.addEventListener("pointerleave", () => {
      this.hover = null;
      this.tip.hidden = true;
      this.updateCenter();
      this.draw();
    });
    this.canvas.addEventListener("click", (e) => this.click(e));
    this.canvas.addEventListener("dblclick", (e) => this.dbl(e));
    this.canvas.addEventListener("contextmenu", (e) => {
      const it = this.hit(e);
      if (!it) return;
      e.preventDefault();
      select(it.node.id, "map");
      const row = await_row(it.node);
      contextMenu(e.clientX, e.clientY, itemMenu(row, it.node.d && it.node.id !== this.focusId ? [{ label: "Zoom In", symbol: "plus.magnifyingglass", run: () => this.zoomTo(it.node.id) }] : []));
    });
    this.renderLegend();
  }

  private renderLegend() {
    clear(this.legend);
    if (this.colorBy !== "kind") {
      this.legend.append(h("span.dim", null, "Double-click a folder to zoom in · right-click for actions"));
      return;
    }
    for (const k of Object.values(KINDS)) {
      if (k.id === "folder") continue;
      this.legend.append(h("span.lg", null, h("i", { style: `background:${k.color}` }), k.name));
    }
  }

  private resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.dpr = devicePixelRatio || 1;
    this.W = Math.max(10, Math.floor(r.width));
    this.H = Math.max(10, Math.floor(r.height));
    this.canvas.width = this.W * this.dpr;
    this.canvas.height = this.H * this.dpr;
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
    if (this.cur) this.cur = this.makeLayout(this.cur.root);
    this.old = null;
    this.draw();
  }

  private makeLayout(root: MNode): Layout {
    const boxes = this.mode === "treemap" ? layoutTreemap(root, this.W, this.H) : [];
    const arcs = this.mode === "sunburst" ? layoutSunburst(root) : [];
    const byId = new Map<number, Box | Arc>();
    for (const b of boxes) byId.set(b.node.id, b);
    for (const a of arcs) byId.set(a.node.id, a);
    return { root, boxes, arcs, byId };
  }

  /** Load the map rooted at `id`; animate from the old view. */
  async go(id: number, dir: "in" | "out" | "fade") {
    if (!store.tree) return;
    const token = ++this.loading;
    const budget = this.mode === "treemap" ? 3500 : 2500;
    const data = await api<MNode>(`/api/map?id=${id}&budget=${budget}&depth=${this.mode === "treemap" ? 14 : RINGS}`).catch(() => null);
    if (token !== this.loading || !data) return;
    const next = this.makeLayout(data);
    const prev = this.cur;
    // Where the transition starts from.
    this.from = null;
    if (prev && dir === "in") {
      const b = prev.byId.get(id);
      if (b) this.from = "x" in b ? { x: b.x, y: b.y, w: b.w, h: b.h, a0: 0, a1: TAU, depth: 0 } : { x: 0, y: 0, w: this.W, h: this.H, a0: b.a0, a1: b.a1, depth: b.depth };
    } else if (prev && dir === "out") {
      const b = next.byId.get(this.focusId);
      if (b) this.from = "x" in b ? { x: b.x, y: b.y, w: b.w, h: b.h, a0: 0, a1: TAU, depth: 0 } : { x: 0, y: 0, w: this.W, h: this.H, a0: b.a0, a1: b.a1, depth: b.depth };
    }
    this.dir = this.from ? dir : "fade";
    this.old = prev;
    this.cur = next;
    this.focusId = id;
    if (store.focus !== id) setFocus(id);
    this.hover = null;
    this.tip.hidden = true;
    this.renderCrumbs();
    this.updateCenter();
    if (reducedMotion.matches || !prev) {
      this.t.value = this.t.target = 1;
      this.old = null;
      this.draw();
      return;
    }
    this.t.value = 0;
    this.t.velocity = 0;
    this.t.target = 1;
    animate((dt) => {
      const moving = this.t.step(dt);
      if (!moving) this.old = null;
      this.draw();
      return moving;
    });
  }

  async zoomTo(id: number) {
    if (id === this.focusId) return;
    // In or out? Out if `id` is an ancestor of the current focus.
    const info = await nodeInfo(this.focusId);
    const isAncestor = info?.chain.some((c) => c.id === id);
    this.go(id, isAncestor ? "out" : this.cur?.byId.has(id) ? "in" : "fade");
  }

  async up() {
    const info = await nodeInfo(this.focusId);
    if (info && info.chain.length > 1) this.go(info.chain[info.chain.length - 2].id, "out");
  }

  private async renderCrumbs() {
    const info = await nodeInfo(this.focusId);
    clear(this.crumbs);
    if (!info) return;
    const chain = info.chain;
    const shown = chain.length > 4 ? [chain[0], null, ...chain.slice(-3)] : chain;
    shown.forEach((c, i) => {
      if (i) this.crumbs.append(sf("chevron.right", 9, "semibold"));
      if (!c) return this.crumbs.append(h("span.dim", null, "…"));
      const isLast = c.id === this.focusId;
      this.crumbs.append(h("button.crumb", { type: "button", "aria-current": isLast ? "page" : null, onclick: () => !isLast && this.go(c.id, "out") }, c.id === 0 ? store.tree?.label ?? c.name : c.name));
    });
    this.crumbs.append(h("span.crumb-size.num", null, bytes(this.cur?.root.v ?? 0)));
  }

  // ---------- drawing ----------
  private fill(item: Box | Arc, depthFromRoot: number): string {
    const p = colors();
    const n = item.node;
    if (this.colorBy === "kind") {
      if (n.d && n.c && n.c.length) return resolve(mix(p.folder, p.surface, 0));
      const k = kindOf(n.n, n.d ? F.DIR : 0);
      return resolve(n.d ? p.folder : p.kinds[k.id]);
    }
    const base = p.branch[item.branch % p.branch.length];
    // Muted, and each level a step closer to the surface so nesting reads clearly.
    const step = Math.min(0.78, 0.42 + (depthFromRoot - 1) * 0.1) - (n.d ? 0 : 0.1);
    return resolve(mix(base, p.surface, p.dark ? Math.min(0.85, step + 0.06) : step));
  }

  draw() {
    const g = this.g;
    if (!g || !this.cur) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.W, this.H);
    const t = Math.min(1.08, this.t.value);
    if (this.mode === "treemap") this.drawTreemap(t);
    else this.drawSunburst(t);
  }

  private camera(t: number) {
    // Returns the transform for the new layout and for the old one.
    const W = this.W, H = this.H;
    const f = this.from;
    const lerp = (a: number, b: number) => a + (b - a) * t;
    if (!this.old || !f || this.dir === "fade") return { cur: (x: number, y: number) => [x, y], k: 1, old: null as null | ((x: number, y: number) => number[]), ok: 1 };
    if (this.dir === "in") {
      // New view grows out of the old block f.
      const R = { x: lerp(f.x, 0), y: lerp(f.y, 0), w: lerp(f.w, W), h: lerp(f.h, H) };
      const sx = R.w / W, sy = R.h / H;
      const ox = R.w / f.w, oy = R.h / f.h;
      return {
        cur: (x: number, y: number) => [R.x + x * sx, R.y + y * sy],
        k: Math.min(sx, sy),
        old: (x: number, y: number) => [R.x + (x - f.x) * ox, R.y + (y - f.y) * oy],
        ok: Math.min(ox, oy),
      };
    }
    // Out: the camera pulls back from f (in new-layout coordinates) to the full view.
    const C = { x: lerp(f.x, 0), y: lerp(f.y, 0), w: lerp(f.w, W), h: lerp(f.h, H) };
    const sx = W / C.w, sy = H / C.h;
    const fx = (f.x - C.x) * sx, fy = (f.y - C.y) * sy, fw = f.w * sx, fh = f.h * sy;
    return {
      cur: (x: number, y: number) => [(x - C.x) * sx, (y - C.y) * sy],
      k: Math.min(sx, sy),
      old: (x: number, y: number) => [fx + (x / W) * fw, fy + (y / H) * fh],
      ok: Math.min(fw / W, fh / H),
    };
  }

  private drawTreemap(t: number) {
    const g = this.g;
    const cam = this.camera(Math.max(0, Math.min(1, t)));
    const p = colors();
    const drawBoxes = (L: Layout, map: (x: number, y: number) => number[], alpha: number, labels: boolean) => {
      g.globalAlpha = alpha;
      for (const b of L.boxes) {
        if (b.depth === 0) continue;
        const [x0, y0] = map(b.x, b.y);
        const [x1, y1] = map(b.x + b.w, b.y + b.h);
        const w = x1 - x0, hh = y1 - y0;
        if (w < 0.6 || hh < 0.6 || x1 < 0 || y1 < 0 || x0 > this.W || y0 > this.H) continue;
        g.fillStyle = this.fill(b, b.depth);
        g.fillRect(x0 + 0.5, y0 + 0.5, Math.max(0, w - 1), Math.max(0, hh - 1));
      }
      if (!labels) return;
      g.textBaseline = "middle";
      for (const b of L.boxes) {
        if (b.depth === 0) continue;
        const [x0, y0] = map(b.x, b.y);
        const [x1, y1] = map(b.x + b.w, b.y + b.h);
        const w = x1 - x0, hh = y1 - y0;
        const strip = b.head ? b.head * (hh / b.h) : 0;
        if (w < 46 || hh < 15) continue;
        const isDir = b.node.d && b.node.c && b.node.c.length;
        if (isDir && strip < 11) continue;
        const y = isDir ? y0 + strip / 2 + 1 : y0 + 10;
        g.font = `${isDir ? 600 : 400} 11px -apple-system, BlinkMacSystemFont, sans-serif`;
        g.fillStyle = p.label;
        const size = bytes(b.node.v);
        const name = b.node.n;
        const room = w - 10;
        let label = name;
        const sw = g.measureText(size).width;
        if (isDir && g.measureText(`${name}  ${size}`).width <= room) {
          g.fillText(name, x0 + 5, y);
          g.fillStyle = p.label2;
          g.font = "400 11px -apple-system, BlinkMacSystemFont, sans-serif";
          g.fillText(size, x0 + w - 5 - sw, y);
          continue;
        }
        while (label.length > 1 && g.measureText(label).width > room) label = label.slice(0, -2) + "…";
        if (label.length <= 2) continue;
        g.fillText(label, x0 + 5, y);
        if (!isDir && hh > 30) {
          g.fillStyle = p.label2;
          g.font = "400 10.5px -apple-system, BlinkMacSystemFont, sans-serif";
          if (sw < room) g.fillText(size, x0 + 5, y + 14);
        }
      }
    };
    g.save();
    if (this.old && cam.old) drawBoxes(this.old, cam.old, Math.max(0, 1 - t), false);
    if (this.old && cam.old) {
      // Clip the new view to the growing block so it reads as one surface.
      const [x0, y0] = cam.cur(0, 0);
      const [x1, y1] = cam.cur(this.W, this.H);
      g.beginPath();
      g.rect(x0, y0, x1 - x0, y1 - y0);
      g.clip();
    }
    drawBoxes(this.cur!, cam.cur, this.old && this.dir === "fade" ? Math.min(1, t) : 1, t > 0.6);
    g.restore();
    g.globalAlpha = 1;
    // Selection and hover outlines.
    const outline = (b: Box | Arc | undefined | null, color: string, width: number) => {
      if (!b || !("x" in b) || b.depth === 0) return;
      const [x0, y0] = cam.cur(b.x, b.y);
      const [x1, y1] = cam.cur(b.x + b.w, b.y + b.h);
      g.strokeStyle = color;
      g.lineWidth = width;
      g.strokeRect(x0 + width / 2, y0 + width / 2, x1 - x0 - width, y1 - y0 - width);
    };
    outline(this.hover, resolve("color-mix(in srgb, var(--label) 55%, transparent)"), 1.5);
    if (store.selected !== null) outline(this.cur!.byId.get(store.selected), resolve("var(--accent)"), 2);
  }

  private sunGeo() {
    const R = Math.max(40, Math.min(this.W, this.H) / 2 - 14);
    const r0 = R * 0.24;
    const ring = (R - r0) / RINGS;
    return { cx: this.W / 2, cy: this.H / 2, R, r0, ring };
  }

  private drawSunburst(t: number) {
    const g = this.g;
    const { cx, cy, r0, ring } = this.sunGeo();
    const p = colors();
    const tt = Math.max(0, Math.min(1, t));
    const f = this.from;
    const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
    const drawArcs = (L: Layout, amap: (a: number) => number, dOff: number, alpha: number) => {
      g.globalAlpha = alpha;
      for (const a of L.arcs) {
        if (a.depth === 0) continue;
        const d = a.depth + dOff;
        const ri = r0 + (d - 1) * ring;
        const ro = ri + ring;
        if (ri < 0) continue;
        const s = amap(a.a0) - Math.PI / 2, e = amap(a.a1) - Math.PI / 2;
        if (e - s < 0.003) continue;
        g.beginPath();
        g.arc(cx, cy, ro, s, e);
        g.arc(cx, cy, Math.max(0, ri), e, s, true);
        g.closePath();
        g.fillStyle = this.fill(a, a.depth);
        g.fill();
        g.strokeStyle = resolve("var(--surface)");
        g.lineWidth = 1;
        g.stroke();
      }
    };
    if (this.old && f && this.dir !== "fade") {
      if (this.dir === "in") {
        // New rings open out of the chosen sector.
        drawArcs(this.old, (a) => a, 0, 1 - tt);
        drawArcs(this.cur!, (a) => lerp(f.a0 + (a / TAU) * (f.a1 - f.a0), a, tt), lerp(f.depth, 0, tt), Math.min(1, 0.4 + tt));
      } else {
        drawArcs(this.cur!, (a) => a, 0, Math.min(1, 0.3 + tt));
        drawArcs(this.old, (a) => lerp(a, f.a0 + (a / TAU) * (f.a1 - f.a0), tt), lerp(0, f.depth, tt), 1 - tt);
      }
    } else {
      if (this.old) drawArcs(this.old, (a) => a, 0, 1 - tt);
      drawArcs(this.cur!, (a) => a, 0, this.old ? tt : 1);
    }
    g.globalAlpha = 1;
    // Centre disc: the focus folder (click to zoom out).
    g.beginPath();
    g.arc(cx, cy, r0 - 2, 0, TAU);
    g.fillStyle = resolve(mix(p.label, p.surface, 0.93));
    g.fill();
    const ring_ = (a: Arc | undefined | null, color: string, w: number) => {
      if (!a || "x" in a || a.depth === 0) return;
      const ri = r0 + (a.depth - 1) * ring, ro = ri + ring;
      g.beginPath();
      g.arc(cx, cy, ro - w / 2, a.a0 - Math.PI / 2, a.a1 - Math.PI / 2);
      g.arc(cx, cy, ri + w / 2, a.a1 - Math.PI / 2, a.a0 - Math.PI / 2, true);
      g.closePath();
      g.strokeStyle = color;
      g.lineWidth = w;
      g.stroke();
    };
    if (!this.old) {
      ring_(this.hover as Arc, resolve("color-mix(in srgb, var(--label) 55%, transparent)"), 1.5);
      if (store.selected !== null) ring_(this.cur!.byId.get(store.selected) as Arc, resolve("var(--accent)"), 2);
    }
  }

  private updateCenter() {
    if (this.mode !== "sunburst" || !this.cur) {
      this.center.hidden = true;
      return;
    }
    const { r0 } = this.sunGeo();
    const n = this.hover?.node ?? this.cur.root;
    this.center.hidden = false;
    this.center.style.width = this.center.style.height = `${r0 * 2 - 16}px`;
    clear(this.center);
    this.center.append(...([
      h("strong", null, bytes(n.v)),
      h("span", null, n.id === this.cur.root.id && n.id === 0 ? store.tree?.label ?? n.n : n.n),
      this.hover && this.hover.node !== this.cur.root ? h("small", null, pct(n.v, this.cur.root.v)) : this.focusId !== 0 ? h("small", null, "Click to zoom out") : null,
    ].filter(Boolean) as Node[]));
  }

  // ---------- interaction ----------
  private hit(e: MouseEvent): Box | Arc | null {
    if (!this.cur || this.old) return null;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (this.mode === "treemap") {
      for (let i = this.cur.boxes.length - 1; i >= 0; i--) {
        const b = this.cur.boxes[i];
        if (b.depth > 0 && x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return b;
      }
      return null;
    }
    const { cx, cy, r0, ring } = this.sunGeo();
    const dx = x - cx, dy = y - cy;
    const rr = Math.hypot(dx, dy);
    if (rr < r0) return this.cur.arcs[0];
    const depth = Math.floor((rr - r0) / ring) + 1;
    let ang = Math.atan2(dy, dx) + Math.PI / 2;
    if (ang < 0) ang += TAU;
    return this.cur.arcs.find((a) => a.depth === depth && ang >= a.a0 && ang < a.a1) ?? null;
  }

  private move(e: PointerEvent) {
    const it = this.hit(e);
    if (it !== this.hover) {
      this.hover = it && (it.depth > 0 ? it : null);
      this.draw();
      this.updateCenter();
    }
    if (!this.hover || !this.cur) {
      this.tip.hidden = true;
      this.canvas.style.cursor = it && it.depth === 0 && this.focusId !== 0 ? "zoom-out" : "default";
      return;
    }
    const n = this.hover.node;
    this.canvas.style.cursor = n.d && n.c ? "zoom-in" : "default";
    clear(this.tip);
    this.tip.append(
      h("div.tip-name", null, sf(n.d ? "folder.fill" : kindOf(n.n, 0).symbol, 12), h("span", null, n.n)),
      h("div.tip-meta", null, h("span.num", null, bytes(n.v)), h("span.dim", null, ` · ${pct(n.v, this.cur.root.v)} of ${this.cur.root.id === 0 ? store.tree?.label : this.cur.root.n}`)),
    );
    this.tip.hidden = false;
    const r = this.canvas.getBoundingClientRect();
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    let x = e.clientX - r.left + 14, y = e.clientY - r.top + 16;
    if (x + tw > this.W - 6) x = e.clientX - r.left - tw - 12;
    if (y + th > this.H - 6) y = e.clientY - r.top - th - 12;
    this.tip.style.transform = `translate(${x}px, ${y}px)`;
  }

  private click(e: MouseEvent) {
    const it = this.hit(e);
    if (!it) return;
    if (it.depth === 0) {
      if (this.mode === "sunburst" && this.focusId !== 0) this.up();
      return;
    }
    select(it.node.id, "map");
    // Sunburst: one click on a folder ring zooms in (like a pie you can open).
    if (this.mode === "sunburst" && it.node.d && it.node.c) this.go(it.node.id, "in");
  }

  private dbl(e: MouseEvent) {
    const it = this.hit(e);
    if (!it || it.depth === 0 || this.mode === "sunburst") return;
    // Zoom to the outermost folder under the pointer that isn't the current focus.
    let target: Box | null = it as Box;
    if (!target.node.d) {
      const parent = this.cur!.boxes.filter((b) => b.depth === 1 && b.node.d).find((b) => b.x <= target!.x && b.y <= target!.y && b.x + b.w >= target!.x + target!.w && b.y + b.h >= target!.y + target!.h);
      if (!parent) return quickLook(it.node.id);
      target = parent;
    } else {
      // Prefer the first-level folder, so one double-click goes one level down.
      const top = this.cur!.boxes.find((b) => b.depth === 1 && b.x <= target!.x + 0.1 && b.y <= target!.y + 0.1 && b.x + b.w >= target!.x + target!.w - 0.1 && b.y + b.h >= target!.y + target!.h - 0.1);
      if (top && top.node.d) target = top;
    }
    if (target.node.c) this.go(target.node.id, "in");
  }

  show() {
    this.visible = true;
    if (!store.tree) {
      this.empty();
      return;
    }
    this.host.querySelector(".map-empty")?.remove();
    if (!this.cur) this.go(store.focus, "fade");
    else if (store.focus !== this.focusId) this.zoomTo(store.focus);
    else this.draw();
  }

  private empty() {
    if (this.host.querySelector(".map-empty")) return;
    this.host.append(h("div.map-empty.empty", null, sf("square.grid.2x2", 28), h("p", null, "Scan a disk or folder to see its map."), h("p.hint", null, "Choose one from Locations in the sidebar.")));
  }
}

// The context menu needs a Row; the map only has the basics, which is enough.
function await_row(n: MNode): Row {
  return { id: n.id, name: n.n, size: n.v, alloc: n.v, files: 0, dirs: 0, mtime: 0, flags: n.d ? F.DIR : 0, kids: n.c?.length ?? 0 };
}

let view: MapView | null = null;
registerPanel({
  id: "map",
  title: "Map",
  symbol: "square.grid.2x2",
  placement: "main",
  order: 20,
  shortcut: "2",
  mount(host, ctx) {
    host.classList.add("map-host");
    view = new MapView(host, ctx);
    on("tree", () => view && (view.host.querySelector(".map-empty")?.remove()));
  },
  show() {
    view?.show();
  },
  hide() {
    if (view) view.visible = false;
  },
});

addShortcut({
  keys: "⌘↑",
  label: "Zoom the map out",
  group: "Map",
  match: (e) => (e.metaKey || e.ctrlKey) && e.key === "ArrowUp",
  run: () => view?.visible && view.up(),
});
