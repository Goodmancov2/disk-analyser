// Damped spring used for every animated state in the app. One parameter set,
// so motion feels consistent: fast settle, a hint of overshoot, never bouncy.
export const SPRING = { stiffness: 420, damping: 30 }; // wobble / position
export const SPRING_SOFT = { stiffness: 190, damping: 26 }; // fades, highlights

export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

export class Spring {
  value: number;
  target: number;
  velocity = 0;
  constructor(v: number, public p = SPRING) {
    this.value = v;
    this.target = v;
  }
  /** Advance by dt seconds; returns true while still moving. */
  step(dt: number): boolean {
    const { stiffness: k, damping: c } = this.p;
    // Sub-step for stability at low frame rates.
    const n = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = -k * (this.value - this.target) - c * this.velocity;
      this.velocity += a * h;
      this.value += this.velocity * h;
    }
    const moving = Math.abs(this.velocity) > 1e-3 || Math.abs(this.value - this.target) > 1e-3;
    if (!moving) {
      this.value = this.target;
      this.velocity = 0;
    }
    return moving;
  }
  impulse(v: number) {
    this.velocity += v;
  }
}

/** Shared animation loop: callbacks return true to keep running. */
const tasks = new Set<(dt: number) => boolean>();
let last = 0;
let running = false;
function frame(t: number) {
  const dt = Math.min(0.05, last ? (t - last) / 1000 : 1 / 60);
  last = t;
  for (const task of [...tasks]) if (!task(dt)) tasks.delete(task);
  if (tasks.size) requestAnimationFrame(frame);
  else {
    running = false;
    last = 0;
  }
}
export function animate(task: (dt: number) => boolean) {
  tasks.add(task);
  if (!running) {
    running = true;
    requestAnimationFrame(frame);
  }
}

/** Spring an element's numeric CSS custom properties toward targets. */
export function springTo(el: HTMLElement, props: Record<string, number>, p = SPRING, unit = "px") {
  const store = ((el as any).__springs ??= {}) as Record<string, Spring>;
  for (const [k, v] of Object.entries(props)) {
    store[k] ??= new Spring(v, p);
    store[k].target = v;
    if (reducedMotion.matches) {
      store[k].value = v;
      store[k].velocity = 0;
      el.style.setProperty(k, `${v}${unit}`);
    }
  }
  if (reducedMotion.matches) return;
  animate((dt) => {
    let moving = false;
    for (const k of Object.keys(props)) {
      moving = store[k].step(dt) || moving;
      el.style.setProperty(k, `${store[k].value}${unit}`);
    }
    return moving;
  });
}
