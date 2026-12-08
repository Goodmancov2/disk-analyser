import { settings } from "./settings";
import type { Row } from "./store";

const SI = ["bytes", "kB", "MB", "GB", "TB", "PB"];
const BIN = ["bytes", "KiB", "MiB", "GiB", "TiB", "PiB"];

/** Human size in the user's chosen units (SI like Finder, or binary). */
export function bytes(n: number | null | undefined, digits?: number): string {
  if (n === null || n === undefined || !isFinite(n)) return "—";
  const bin = settings.units === "binary";
  const k = bin ? 1024 : 1000;
  const names = bin ? BIN : SI;
  if (n < k) return n === 1 ? "1 byte" : `${n} bytes`;
  let i = 0;
  let v = n;
  while (v >= k && i < names.length - 1) {
    v /= k;
    i++;
  }
  const d = digits ?? (v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return `${v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })} ${names[i]}`;
}

/** Size of a row in the current mode (size on disk, or logical). */
export const sizeOf = (r: { alloc: number; size: number }) => (settings.size_mode === "logical" ? r.size : r.alloc);
export const sizeLabel = () => (settings.size_mode === "logical" ? "Size" : "Size on Disk");

export function count(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString();
}

export function compact(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: n > 99999 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);
}

export function pct(part: number, whole: number): string {
  if (!whole) return "—";
  const p = (part / whole) * 100;
  if (p > 0 && p < 0.1) return "<0.1 %";
  return `${p.toFixed(p >= 99.95 || p === 0 ? 0 : 1)} %`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
export function date(secs: number): string {
  if (!secs) return "—";
  const d = new Date(secs * 1000);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `Today ${timeFmt.format(d)}`;
  const y = new Date(today.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${timeFmt.format(d)}`;
  return dateFmt.format(d);
}

export function duration(s: number): string {
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s % 60)} s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days ${h % 24} h`;
}

// ---------- file kinds ----------
export interface Kind {
  id: string;
  name: string;
  color: string;
  symbol: string;
}
export const KINDS: Record<string, Kind> = {
  folder: { id: "folder", name: "Folders", color: "var(--k-folder)", symbol: "folder.fill" },
  app: { id: "app", name: "Apps & Bundles", color: "var(--k-app)", symbol: "app.badge" },
  video: { id: "video", name: "Video", color: "var(--k-video)", symbol: "film" },
  audio: { id: "audio", name: "Audio", color: "var(--k-audio)", symbol: "music.note" },
  image: { id: "image", name: "Images", color: "var(--k-image)", symbol: "photo" },
  doc: { id: "doc", name: "Documents", color: "var(--k-doc)", symbol: "doc.text" },
  archive: { id: "archive", name: "Archives & Disk Images", color: "var(--k-archive)", symbol: "doc.zipper" },
  code: { id: "code", name: "Code & Data", color: "var(--k-code)", symbol: "chevron.left.forwardslash.chevron.right" },
  system: { id: "system", name: "System & Libraries", color: "var(--k-system)", symbol: "gearshape" },
  other: { id: "other", name: "Other", color: "var(--k-other)", symbol: "doc" },
};
const EXT: Record<string, string> = {};
const add = (k: string, list: string) => list.split(" ").forEach((e) => (EXT[e] = k));
add("video", "mp4 m4v mov avi mkv wmv flv webm mpg mpeg 3gp mts m2ts braw r3d prproj fcpxml");
add("audio", "mp3 m4a aac wav aiff aif flac ogg opus alac caf mid midi logicx band");
add("image", "jpg jpeg png gif heic heif tif tiff bmp webp raw cr2 cr3 nef arw dng orf rw2 psd ai svg ico icns exr");
add("doc", "pdf doc docx pages key keynote numbers xls xlsx ppt pptx txt rtf md csv epub odt ods odp tex");
add("archive", "zip gz tgz bz2 xz 7z rar tar dmg iso img sparseimage sparsebundle pkg mpkg xip zst lz4 cab ipa apk");
add("code", "js ts tsx jsx mjs cjs json py rb go rs c h cc cpp hpp m mm swift java kt class jar php html css scss sql sqlite db sqlite3 wasm map lock yml yaml toml xml plist o a rlib rmeta pyc whl node bin dat parquet gguf safetensors pt pth onnx ckpt");
add("system", "dylib so framework kext bundle plugin car nib strings lproj tbd log cache tmp vmem swap photoslibrary");
add("app", "app appex");

export function kindOf(name: string, flags: number): Kind {
  if (flags & 64) return KINDS.app; // package
  if (flags & 1) return KINDS.folder;
  const i = name.lastIndexOf(".");
  const ext = i > 0 ? name.slice(i + 1).toLowerCase() : "";
  return KINDS[EXT[ext] ?? "other"];
}
export function kindOfExt(ext: string): Kind {
  return KINDS[EXT[ext] ?? "other"];
}

export const F = { DIR: 1, SYMLINK: 2, ERROR: 4, REMOVED: 8, HARDLINK: 16, OTHER_VOL: 32, PACKAGE: 64, EXCLUDED: 128 };

/** SF Symbol for a row in lists. */
export function symbolFor(r: Pick<Row, "name" | "flags">): string {
  const f = r.flags;
  if (f & F.ERROR && f & F.DIR) return "lock.fill";
  if (f & F.OTHER_VOL) return "externaldrive";
  if (f & F.EXCLUDED) return "eye.slash";
  if (f & F.SYMLINK) return "arrow.turn.up.right";
  if (f & F.HARDLINK) return "link";
  if (f & F.PACKAGE) return /\.app$/i.test(r.name) ? "app.dashed" : "shippingbox";
  if (f & F.DIR) return "folder.fill";
  return kindOf(r.name, f).symbol;
}

export function middleEllipsis(s: string, max = 80): string {
  if (s.length <= max) return s;
  const half = Math.floor((max - 1) / 2);
  return s.slice(0, half) + "…" + s.slice(s.length - half);
}
