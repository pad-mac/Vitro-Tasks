// Fonts of your own: files uploaded in Settings are synced settings rows
// (`font:file:<id>` = { name, data (base64) }), so every device has them; three
// choices pick one each for the interface, the big titles (list names, months)
// and descriptions (`font:ui`, `font:title`, `font:notes`; empty: the app's own).

export type FontSlot = "ui" | "title" | "notes";
export const FONT_SLOTS: { slot: FontSlot; label: string }[] = [
  { slot: "ui", label: "Interface" },
  { slot: "title", label: "Titles" },
  { slot: "notes", label: "Descriptions" },
];

/** The largest file taken (it goes to every device). */
export const FONT_MAX_BYTES = 3 * 1024 * 1024;
export const FONT_FILE = "font:file:";

export interface FontFile {
  id: string;
  name: string;
}

interface Stored {
  name: string;
  data: string;
  variable?: boolean;
}

function parse(raw: string | undefined): Stored | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as Stored;
    return typeof x.name === "string" && typeof x.data === "string" && x.data ? x : null;
  } catch {
    return null;
  }
}

/** The uploaded fonts, by name. */
export function fontFiles(settings: Record<string, string>): FontFile[] {
  return Object.keys(settings)
    .filter((k) => k.startsWith(FONT_FILE))
    .map((k) => ({ id: k.slice(FONT_FILE.length), stored: parse(settings[k]) }))
    .filter((x): x is { id: string; stored: Stored } => !!x.stored)
    .map((x) => ({ id: x.id, name: x.stored.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a TrueType / OpenType / WOFF file has a weight axis (an `fvar` table). */
export function isVariable(buf: ArrayBuffer): boolean {
  const v = new DataView(buf);
  if (buf.byteLength < 12) return false;
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  const woff = tag(0) === "wOFF";
  const n = v.getUint16(woff ? 12 : 4);
  const start = woff ? 44 : 12;
  const size = woff ? 20 : 16;
  for (let k = 0; k < n && start + k * size + 4 <= buf.byteLength; k++) if (tag(start + k * size) === "fvar") return true;
  return false;
}

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(s);
}

function fromBase64(data: string): ArrayBuffer {
  const s = atob(data);
  const bytes = new Uint8Array(s.length);
  for (let k = 0; k < s.length; k++) bytes[k] = s.charCodeAt(k);
  return bytes.buffer;
}

/** The family each loaded font file is known by (decoded once). */
const loaded = new Map<string, string>();

function family(id: string, stored: Stored): string | null {
  const known = loaded.get(id);
  if (known) return known;
  if (typeof FontFace === "undefined") return null;
  const name = `vitro-font-${id}`;
  try {
    const face = new FontFace(name, fromBase64(stored.data), stored.variable ? { weight: "100 900" } : {});
    document.fonts.add(face);
    void face.load().catch(() => {});
    loaded.set(id, name);
    return name;
  } catch {
    return null;
  }
}

/** Puts the chosen fonts in place (the app's own where none is chosen, or its file is gone). */
export function applyFonts(settings: Record<string, string>) {
  const root = document.documentElement.style;
  for (const { slot } of FONT_SLOTS) {
    const id = settings[`font:${slot}`];
    const stored = id ? parse(settings[FONT_FILE + id]) : null;
    const fam = id && stored ? family(id, stored) : null;
    const prop = slot === "ui" ? "--font" : `--font-${slot}`;
    if (fam) root.setProperty(prop, `"${fam}", "Inter Variable", "Inter", "Segoe UI", system-ui, sans-serif`);
    else root.removeProperty(prop);
  }
}
