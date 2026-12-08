// <sf-symbol name="airplane" size="13" weight="regular">
// Real SF Symbols, rendered by AppKit in the backend and used as a CSS mask so they
// take `currentColor` like a glyph. Sized from the symbol's own metrics.
import { apiBlobUrl } from "./api";

const cache = new Map<string, Promise<{ url: string; w: number; h: number }>>();

export function loadSymbol(name: string, size = 13, weight = "regular") {
  const key = `${name}|${size}|${weight}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      apiBlobUrl(`/api/symbol/${encodeURIComponent(name)}?size=${size}&weight=${weight}`).then(
        (url) =>
          new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve({ url, w: img.naturalWidth / 2, h: img.naturalHeight / 2 });
            img.onerror = reject;
            img.src = url;
          }),
      ),
    );
  }
  return cache.get(key)!;
}

class SFSymbol extends HTMLElement {
  static observedAttributes = ["name", "size", "weight"];
  connectedCallback() {
    this.render();
  }
  attributeChangedCallback() {
    if (this.isConnected) this.render();
  }
  private async render() {
    const name = this.getAttribute("name");
    if (!name) return;
    const size = Number(this.getAttribute("size") ?? 13);
    const weight = this.getAttribute("weight") ?? "regular";
    this.setAttribute("aria-hidden", "true");
    this.style.width = this.style.width || `${size}px`;
    this.style.height = this.style.height || `${size}px`;
    try {
      const s = await loadSymbol(name, size, weight);
      if (this.getAttribute("name") !== name) return;
      this.style.width = `${s.w}px`;
      this.style.height = `${s.h}px`;
      this.style.setProperty("--sf", `url(${s.url})`);
      this.classList.add("ready");
    } catch {
      this.classList.add("missing");
    }
  }
}
customElements.define("sf-symbol", SFSymbol);

export function sf(name: string, size = 13, weight = "regular"): HTMLElement {
  const el = document.createElement("sf-symbol");
  el.setAttribute("name", name);
  el.setAttribute("size", String(size));
  el.setAttribute("weight", weight);
  return el;
}
