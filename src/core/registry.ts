// Panel registry. Every view (tree, map, largest files, …) is a self-contained module
// that registers itself here; the shell builds navigation, shortcuts and layout from it.

export interface ShellContext {
  showPanel(id: string): void;
  showInspector(id: string): void;
  toast(message: string, tone?: "info" | "warn" | "error"): void;
  setSubtitle(panelId: string, text: string): void;
  openSettings(section?: string): void;
  current: string;
}

export interface PanelModule {
  id: string;
  title: string;
  /** SF Symbol name */
  symbol: string;
  placement: "main" | "inspector";
  order: number;
  /** ⌘ + this key shows the panel */
  shortcut?: string;
  /** Nav group heading in the sidebar */
  group?: string;
  mount(host: HTMLElement, ctx: ShellContext): void;
  show?(): void;
  hide?(): void;
}

const panels: PanelModule[] = [];
const listeners = new Set<() => void>();

export function registerPanel(p: PanelModule) {
  if (panels.some((x) => x.id === p.id)) throw new Error(`panel ${p.id} registered twice`);
  panels.push(p);
  panels.sort((a, b) => a.order - b.order);
  listeners.forEach((l) => l());
}

export function getPanels(placement?: PanelModule["placement"]) {
  return panels.filter((p) => !placement || p.placement === placement);
}

export function onRegistryChange(fn: () => void) {
  listeners.add(fn);
}
