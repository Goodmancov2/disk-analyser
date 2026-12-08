// The app's signature detail: panel borders that notice the pointer.
//  * a soft highlight follows the pointer along the border, easing in and out
//  * crossing a border (or focusing a panel) gives it a tiny, heavily damped
//    spring flex — a pixel or two, settling in ~300 ms
// Any element with class `rb` takes part. Respects reduced motion.
import { Spring, SPRING, SPRING_SOFT, animate, reducedMotion } from "./spring";

interface RB {
  el: HTMLElement;
  rect: DOMRect;
  inside: boolean;
  o: Spring; // highlight strength
  x: Spring; // highlight position (smoothed)
  y: Spring;
  wx: Spring; // wobble offset
  wy: Spring;
  ws: Spring; // wobble scale
  active: boolean;
}

const RANGE = 110; // px from the border where the highlight starts to appear
const items = new Map<HTMLElement, RB>();
let pointer = { x: -1e4, y: -1e4, vx: 0, vy: 0, t: 0 };
let rectsDirty = true;

function register(el: HTMLElement) {
  if (items.has(el)) return;
  items.set(el, {
    el,
    rect: el.getBoundingClientRect(),
    inside: false,
    o: new Spring(0, SPRING_SOFT),
    x: new Spring(0, { stiffness: 700, damping: 52 }),
    y: new Spring(0, { stiffness: 700, damping: 52 }),
    wx: new Spring(0, SPRING),
    wy: new Spring(0, SPRING),
    ws: new Spring(1, SPRING),
    active: false,
  });
  el.addEventListener("focusin", () => flex(el, 0, 0, 0.006));
}

function scan(root: ParentNode) {
  root.querySelectorAll?.<HTMLElement>(".rb").forEach(register);
}

function run(rb: RB) {
  if (rb.active) return;
  rb.active = true;
  animate((dt) => {
    let m = false;
    for (const s of [rb.o, rb.x, rb.y, rb.wx, rb.wy, rb.ws]) m = s.step(dt) || m;
    const st = rb.el.style;
    st.setProperty("--rb-o", rb.o.value.toFixed(3));
    st.setProperty("--mx", `${rb.x.value.toFixed(1)}px`);
    st.setProperty("--my", `${rb.y.value.toFixed(1)}px`);
    st.setProperty("--wx", `${rb.wx.value.toFixed(2)}px`);
    st.setProperty("--wy", `${rb.wy.value.toFixed(2)}px`);
    st.setProperty("--ws", rb.ws.value.toFixed(4));
    if (!m) rb.active = false;
    return m;
  });
}

/** Give an element a small spring flex (dx, dy in px/s impulse, scale impulse). */
export function flex(el: HTMLElement, dx: number, dy: number, ds = 0) {
  const rb = items.get(el);
  if (!rb || reducedMotion.matches) return;
  rb.wx.impulse(dx);
  rb.wy.impulse(dy);
  rb.ws.impulse(ds * 60);
  run(rb);
}

function onMove(e: PointerEvent) {
  const now = performance.now();
  const dt = Math.max(1, now - pointer.t);
  pointer = {
    x: e.clientX,
    y: e.clientY,
    vx: ((e.clientX - pointer.x) / dt) * 1000,
    vy: ((e.clientY - pointer.y) / dt) * 1000,
    t: now,
  };
  if (!pending) {
    pending = true;
    requestAnimationFrame(update);
  }
}
let pending = false;

function update() {
  pending = false;
  if (rectsDirty) {
    for (const rb of items.values()) rb.rect = rb.el.getBoundingClientRect();
    rectsDirty = false;
  }
  for (const rb of items.values()) {
    if (!rb.el.isConnected) {
      items.delete(rb.el);
      continue;
    }
    const r = rb.rect;
    if (r.width === 0) continue;
    // Distance from the pointer to the border line (inside or outside).
    const dx = Math.max(r.left - pointer.x, 0, pointer.x - r.right);
    const dy = Math.max(r.top - pointer.y, 0, pointer.y - r.bottom);
    const outside = Math.hypot(dx, dy);
    const inside = outside === 0;
    const toEdge = inside
      ? Math.min(pointer.x - r.left, r.right - pointer.x, pointer.y - r.top, r.bottom - pointer.y)
      : outside;
    const strength = Math.max(0, 1 - toEdge / RANGE);
    if (strength > 0 || rb.o.target > 0) {
      rb.o.target = strength;
      const lx = pointer.x - r.left;
      const ly = pointer.y - r.top;
      if (rb.o.value < 0.02) {
        // Jump the highlight to the pointer when it first appears.
        rb.x.value = rb.x.target = lx;
        rb.y.value = rb.y.target = ly;
      }
      rb.x.target = lx;
      rb.y.target = ly;
      run(rb);
    }
    if (inside !== rb.inside) {
      rb.inside = inside;
      // Crossing the border: a flex in the direction of travel, clamped so it's never more than ~1.5px.
      const k = 0.06 * (inside ? 1 : -0.6);
      const clamp = (v: number) => Math.max(-90, Math.min(90, v));
      flex(rb.el, clamp(pointer.vx * k), clamp(pointer.vy * k), inside ? 0.0025 : 0);
    }
  }
}

export function initReactiveBorders() {
  scan(document);
  new MutationObserver((muts) => {
    for (const m of muts)
      m.addedNodes.forEach((n) => {
        if (n instanceof HTMLElement) {
          if (n.classList.contains("rb")) register(n);
          scan(n);
        }
      });
    rectsDirty = true;
  }).observe(document.body, { childList: true, subtree: true });
  const dirty = () => (rectsDirty = true);
  addEventListener("resize", dirty);
  addEventListener("scroll", dirty, true);
  new ResizeObserver(dirty).observe(document.body);
  setInterval(dirty, 1000); // layout changes from springs/panels
  addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerleave", () => {
    pointer.x = pointer.y = -1e4;
    requestAnimationFrame(update);
  });
}
