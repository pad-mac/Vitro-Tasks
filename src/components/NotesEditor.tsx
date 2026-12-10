// The description editor: what is written shows formatted while it is written
// (headings, lists, quotes, bold, italic, struck, underlined, links, places) and
// is kept as markdown (lib/markdown). Selecting text brings up a bar with the
// formatting; a place turns the selection into a pill that opens Google Maps.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { blockLine, htmlToBlocks, htmlToNotes, locationLink, notesToHtml, PIN_SVG, safeLink, type Block, type BlockType } from "../lib/markdown";
import { isMobile, openExternal } from "../lib/platform";
import { Icon } from "./ui";

export interface NotesDraft {
  value: string;
  "data-draft": string;
  onChange: (e: { target: { value: string } }) => void;
  onBlur: () => void;
}

const BLOCKS: { type: BlockType; label: string; icon: string }[] = [
  { type: "p", label: "Text", icon: "fmt-text" },
  { type: "h1", label: "Heading 1", icon: "fmt-h1" },
  { type: "h2", label: "Heading 2", icon: "fmt-h2" },
  { type: "h3", label: "Heading 3", icon: "fmt-h3" },
  { type: "ul", label: "Bulleted List", icon: "fmt-ul" },
  { type: "ol", label: "Numbered List", icon: "fmt-ol" },
  { type: "quote", label: "Quote", icon: "fmt-quote" },
];

// ---------- Selection as character offsets (survives redrawing the lines) ----------

function textNodes(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(n as Text);
  return out;
}

function offsetOf(root: HTMLElement, node: Node, offset: number): number {
  let n = 0;
  for (const t of textNodes(root)) {
    if (t === node) return n + offset;
    if (node.nodeType !== Node.TEXT_NODE && node.contains(t)) {
      // A boundary between children: count the text before the child at `offset`.
      const child = node.childNodes[offset];
      if (child && (child === t || child.contains(t))) return n;
    }
    n += t.length;
  }
  return n;
}

function saveSelection(root: HTMLElement): { a: number; b: number } | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer)) return null;
  return { a: offsetOf(root, r.startContainer, r.startOffset), b: offsetOf(root, r.endContainer, r.endOffset) };
}

function pointAt(root: HTMLElement, at: number): [Node, number] {
  let n = 0;
  const nodes = textNodes(root);
  for (const t of nodes) {
    if (at <= n + t.length && !t.parentElement?.closest(".loc-pill")) return [t, at - n];
    n += t.length;
  }
  return [root, root.childNodes.length];
}

function restoreSelection(root: HTMLElement, s: { a: number; b: number } | null) {
  if (!s) return;
  const r = document.createRange();
  const [sn, so] = pointAt(root, s.a);
  const [en, eo] = pointAt(root, s.b);
  r.setStart(sn, so);
  r.setEnd(en, eo);
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

// The selection through a redraw of the lines: two marks put into the text where it starts and
// ends, carried along into the markdown and back, then taken out again. Unlike counting
// characters, this keeps a caret on an empty line on that line (it has no text to count).
const MARK_A = "\uE000";
const MARK_B = "\uE001";

/** Puts the marks in at the selection (one where it is a caret). */
function markSelection(root: HTMLElement): boolean {
  const sel = getSelection();
  if (!sel || !sel.rangeCount) return false;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return false;
  const start = r.cloneRange();
  start.collapse(true);
  if (!r.collapsed) {
    const end = r.cloneRange();
    end.collapse(false);
    end.insertNode(document.createTextNode(MARK_B));
  }
  start.insertNode(document.createTextNode(MARK_A));
  return true;
}

/** Takes the marks out again and puts the selection where they were. */
function takeMarks(root: HTMLElement): void {
  const at: Partial<Record<string, [Node, number]>> = {};
  for (const t of textNodes(root)) {
    for (const m of [MARK_A, MARK_B]) {
      const k = t.data.indexOf(m);
      if (k < 0) continue;
      t.deleteData(k, 1);
      at[m] = [t, k];
    }
  }
  // A text left empty goes; a line left with nothing keeps a break (its height, and a place for the caret).
  for (const m of [MARK_A, MARK_B]) {
    const t = at[m]?.[0];
    if (!(t instanceof Text) || t.data || !t.parentNode) continue;
    const parent = t.parentNode;
    const i = [...parent.childNodes].indexOf(t);
    for (const q of [MARK_A, MARK_B]) if (at[q]?.[0] === t) at[q] = [parent, i];
    t.remove();
    if (!parent.childNodes.length) parent.appendChild(document.createElement("br"));
  }
  const a = at[MARK_A];
  const b = at[MARK_B] ?? a;
  if (!a || !b) return;
  const len = (n: Node) => (n instanceof Text ? n.length : n.childNodes.length);
  const r = document.createRange();
  r.setStart(a[0], Math.min(a[1], len(a[0])));
  r.setEnd(b[0], Math.min(b[1], len(b[0])));
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** Numbered runs count up from their first item's number. */
function renumber(blocks: Block[]): Block[] {
  let n = 0;
  return blocks.map((b, k) => {
    if (b.type !== "ol") return b;
    n = k > 0 && blocks[k - 1].type === "ol" ? n + 1 : (b.n ?? 1);
    return { ...b, n };
  });
}

/** One step of the editor's own history: what it said, and where the selection was. */
interface Step {
  md: string;
  sel: { a: number; b: number } | null;
}

/** The place pill a collapsed caret sits right next to (only zero-width spaces between), if any. */
function pillBeside(root: HTMLElement, backward: boolean): HTMLElement | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
  let node: Node | null = sel.anchorNode;
  const off = sel.anchorOffset;
  if (!node || !root.contains(node)) return null;
  const blank = (s: string) => s.replace(/\u200b/g, "") === "";
  let sib: Node | null;
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node.textContent ?? "";
    if (!blank(backward ? t.slice(0, off) : t.slice(off))) return null;
    sib = backward ? node.previousSibling : node.nextSibling;
  } else {
    sib = backward ? node.childNodes[off - 1] ?? null : node.childNodes[off] ?? null;
  }
  while (sib && sib.nodeType === Node.TEXT_NODE && blank(sib.textContent ?? "")) sib = backward ? sib.previousSibling : sib.nextSibling;
  return sib instanceof HTMLElement && sib.classList.contains("loc-pill") ? sib : null;
}

export function NotesEditor({ draft, placeholder, className = "" }: { draft: NotesDraft; placeholder: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // The description the editor shows right now (so its own changes are not drawn again).
  const shown = useRef<string | null>(null);
  const shownFor = useRef<string | null>(null);
  const [empty, setEmpty] = useState(!draft.value);
  const [focused, setFocused] = useState(false);
  const id = draft["data-draft"];
  // Its own undo history: the browser's own does not survive the redrawing that formatting does.
  const hist = useRef<{ steps: Step[]; i: number; at: number; typing: boolean }>({ steps: [{ md: draft.value, sel: null }], i: 0, at: 0, typing: false });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (draft.value === shown.current && shownFor.current === id) return;
    // While being written in, what comes back from saving is what it shows already.
    if (document.activeElement === el && shownFor.current === id && shown.current !== null) return;
    el.innerHTML = notesToHtml(draft.value);
    // Another task, or a change from elsewhere: a fresh history.
    hist.current = { steps: [{ md: draft.value, sel: null }], i: 0, at: 0, typing: false };
    shown.current = draft.value;
    shownFor.current = id;
    setEmpty(!draft.value);
  }, [draft.value, id]);

  const record = (kind: "typing" | "format", md: string) => {
    const el = ref.current;
    const h = hist.current;
    const sel = el ? saveSelection(el) : null;
    if (h.steps[h.i].md === md) {
      h.steps[h.i].sel = sel;
      return;
    }
    h.steps = h.steps.slice(0, h.i + 1);
    // Typing without a pause is one step.
    if (kind === "typing" && h.typing && h.i > 0 && Date.now() - h.at < 900) h.steps[h.i] = { md, sel };
    else {
      h.steps.push({ md, sel });
      if (h.steps.length > 200) h.steps.shift();
      h.i = h.steps.length - 1;
    }
    h.typing = kind === "typing";
    h.at = Date.now();
  };

  const changed = (kind: "typing" | "format" = "typing") => {
    const el = ref.current;
    // Only ever the task whose text the editor shows.
    if (!el || shownFor.current !== id) return;
    const md = htmlToNotes(el);
    setEmpty(!md && !el.querySelector("li, h1, h2, h3, blockquote, .loc-pill"));
    if (md === shown.current) return;
    record(kind, md);
    shown.current = md;
    draft.onChange({ target: { value: md } });
  };

  /** Back (or forward again) through the history. */
  const travel = (dir: -1 | 1) => {
    const el = ref.current;
    const h = hist.current;
    const k = h.i + dir;
    if (!el || k < 0 || k >= h.steps.length) return;
    // What was typed just before an undo is its own step to come back to.
    h.i = k;
    h.typing = false;
    const step = h.steps[k];
    el.innerHTML = notesToHtml(step.md);
    if (document.activeElement === el) restoreSelection(el, step.sel ?? { a: el.textContent?.length ?? 0, b: el.textContent?.length ?? 0 });
    shown.current = step.md;
    setEmpty(!step.md);
    draft.onChange({ target: { value: step.md } });
  };

  /** Tells the bars that the formatting changed (a caret's bold, say, changes no selection). */
  const notify = () => ref.current?.dispatchEvent(new Event("formatchange"));

  /** The lines the selection touches become `type` (the caret's line, also an empty one). */
  const setBlock = (type: BlockType) => {
    const el = ref.current;
    if (!el || !markSelection(el)) return;
    const blocks = htmlToBlocks(el);
    const a = blocks.findIndex((b) => b.text.includes(MARK_A));
    const z = Math.max(a, blocks.findIndex((b) => b.text.includes(MARK_B)));
    if (a < 0) return takeMarks(el);
    const picked = (k: number) => k >= a && k <= z;
    // Lists and quotes toggle off when every picked line is one already.
    const off = (type === "ul" || type === "ol" || type === "quote") && blocks.every((b, k) => !picked(k) || b.type === type);
    const next = blocks.map((b, k) => (picked(k) ? { ...b, type: off ? "p" : type, n: type === "ol" && !off ? 1 : undefined } : b));
    el.innerHTML = notesToHtml(renumber(next).map(blockLine).join("\n"));
    takeMarks(el);
    changed("format");
    notify();
  };

  const inline = (cmd: "bold" | "italic" | "strikeThrough" | "underline") => {
    document.execCommand(cmd);
    changed("format");
    notify();
  };

  const link = (href: string | null, range: Range | null) => {
    const el = ref.current;
    if (!el || !range) return;
    el.focus();
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    if (href) document.execCommand("createLink", false, href);
    else document.execCommand("unlink");
    changed("format");
    notify();
  };

  /** Takes a place out, with the zero-width space that held the caret beside it. */
  const removePill = (pill: HTMLElement) => {
    const el = ref.current;
    if (!el) return;
    const before = pill.previousSibling;
    const after = pill.nextSibling;
    const r = document.createRange();
    if (after?.nodeType === Node.TEXT_NODE) {
      (after as Text).data = (after as Text).data.replace(/^\u200b+/, "");
      r.setStart(after, 0);
    } else if (before?.nodeType === Node.TEXT_NODE) r.setStart(before, (before as Text).length);
    else r.setStartBefore(pill);
    pill.remove();
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    changed("format");
  };

  /** The selection becomes a place (or, where it holds places, plain text again). */
  const place = () => {
    const el = ref.current;
    const sel = getSelection();
    if (!el || !sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    const pills = [...el.querySelectorAll<HTMLElement>(".loc-pill")].filter((p) => range.intersectsNode(p));
    if (pills.length) {
      for (const p of pills) p.replaceWith(document.createTextNode(p.textContent ?? ""));
      el.normalize();
      changed("format");
      return notify();
    }
    const text = range.toString().replace(/\s+/g, " ").trim();
    if (!text) return;
    const pill = document.createElement("span");
    pill.className = "loc-pill";
    pill.contentEditable = "false";
    pill.dataset.place = text;
    pill.innerHTML = `${PIN_SVG}<span></span>`;
    pill.lastElementChild!.textContent = text;
    range.deleteContents();
    range.insertNode(pill);
    // The caret goes on after it: before the space that follows, or (at the end of a line) after a
    // zero-width one, which a description never keeps (the caret needs text to sit in).
    const next = pill.nextSibling;
    const spaced = next?.nodeType === Node.TEXT_NODE && /^\s/.test(next.textContent ?? "");
    const after = spaced ? (next as Text) : document.createTextNode("\u200b");
    if (!spaced) pill.after(after);
    const r = document.createRange();
    r.setStart(after, spaced ? 0 : 1);
    sel.removeAllRanges();
    sel.addRange(r);
    changed("format");
    notify();
  };

  // Native input events: undo and redo from the system (the Edit menu, iOS), and a place that a
  // Backspace or Delete right beside it takes out whole.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onBefore = (e: InputEvent) => {
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        travel(e.inputType === "historyUndo" ? -1 : 1);
        return;
      }
      if (e.inputType === "deleteContentBackward" || e.inputType === "deleteContentForward") {
        const pill = pillBeside(el, e.inputType === "deleteContentBackward");
        if (pill) {
          e.preventDefault();
          removePill(pill);
        }
      }
    };
    // A place shows as picked while the selection holds it.
    const onSel = () => {
      const sel = getSelection();
      const r = sel && sel.rangeCount && !sel.isCollapsed && el.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
      for (const p of el.querySelectorAll<HTMLElement>(".loc-pill")) p.classList.toggle("is-picked", !!r && r.intersectsNode(p));
    };
    el.addEventListener("beforeinput", onBefore);
    document.addEventListener("selectionchange", onSel);
    return () => {
      el.removeEventListener("beforeinput", onBefore);
      document.removeEventListener("selectionchange", onSel);
    };
  });

  const actions: FormatActions = { onBlock: setBlock, onInline: inline, onLink: link, onPlace: place, onUndo: () => travel(-1), onRedo: () => travel(1) };
  return (
    <>
      <div
        ref={ref}
        className={`${className} rich-editor ${empty ? "is-empty" : ""}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        data-placeholder={placeholder}
        data-draft={id}
        spellCheck
        onInput={() => changed("typing")}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          changed("typing");
          draft.onBlur();
        }}
        onPaste={(e) => {
          // Text only: formatting from elsewhere does not come along.
          e.preventDefault();
          document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("text/plain")) return;
          e.preventDefault();
        }}
        onMouseDown={(e) => {
          const t = e.target as HTMLElement;
          const pill = t.closest<HTMLElement>(".loc-pill");
          const a = t.closest<HTMLAnchorElement>("a[href]");
          const writing = document.activeElement === ref.current;
          // A place: while writing, a click picks it (to remove it, or turn it back into text), a second one opens it.
          if (pill) {
            e.preventDefault();
            e.stopPropagation();
            if (writing && !pill.classList.contains("is-picked") && !e.ctrlKey && !e.metaKey) {
              const r = document.createRange();
              r.selectNode(pill);
              const sel = getSelection();
              sel?.removeAllRanges();
              sel?.addRange(r);
              return;
            }
            const href = locationLink(pill.dataset.place ?? pill.textContent ?? "");
            if (safeLink(href)) void openExternal(href);
            return;
          }
          // A link opens while not writing (or with Ctrl / ⌘ held).
          if (a && (!writing || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            e.stopPropagation();
            const href = a.getAttribute("href")!;
            if (safeLink(href)) void openExternal(href);
          }
        }}
        onKeyDown={(e) => {
          const mod = e.ctrlKey || e.metaKey;
          const k = e.key.toLowerCase();
          if (mod && !e.altKey && k === "z") {
            e.preventDefault();
            travel(e.shiftKey ? 1 : -1);
            return;
          }
          if (mod && !e.altKey && k === "y") {
            e.preventDefault();
            travel(1);
            return;
          }
          if (mod && !e.altKey && !e.shiftKey && (k === "b" || k === "i" || k === "u")) {
            e.preventDefault();
            inline(k === "b" ? "bold" : k === "i" ? "italic" : "underline");
          }
        }}
      />
      {isMobile ? focused && <KeyboardBar editor={ref} actions={actions} /> : <FormatBar editor={ref} actions={actions} />}
    </>
  );
}

// ---------- What the bars show and do ----------

interface FormatActions {
  onBlock: (t: BlockType) => void;
  onInline: (cmd: "bold" | "italic" | "strikeThrough" | "underline") => void;
  onLink: (href: string | null, range: Range | null) => void;
  onPlace: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

interface FormatState {
  block: BlockType;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: boolean;
  link: string | null;
  place: boolean;
  collapsed: boolean;
}

function blockAt(editor: HTMLElement, node: Node | null): BlockType {
  let n: Node | null = node;
  while (n && n !== editor) {
    if (n instanceof HTMLElement) {
      const tag = n.tagName;
      if (tag === "H1") return "h1";
      if (tag === "H2") return "h2";
      if (/^H[3-6]$/.test(tag)) return "h3";
      if (tag === "UL") return "ul";
      if (tag === "OL") return "ol";
      if (tag === "BLOCKQUOTE") return "quote";
    }
    n = n.parentNode;
  }
  return "p";
}

function readState(el: HTMLElement): FormatState | null {
  const sel = getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0);
  const a = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest("a[href]");
  return {
    block: blockAt(el, range.startContainer),
    bold: document.queryCommandState("bold"),
    italic: document.queryCommandState("italic"),
    strike: document.queryCommandState("strikeThrough"),
    underline: document.queryCommandState("underline"),
    link: a && el.contains(a) ? a.getAttribute("href") : null,
    place: !sel.isCollapsed && [...el.querySelectorAll(".loc-pill")].some((p) => range.intersectsNode(p)),
    collapsed: sel.isCollapsed,
  };
}

/** The buttons, the text style menu and the link field: the same in both bars. */
function FormatButtons({ state, actions, touch, menuUp }: { state: FormatState; actions: FormatActions; touch: boolean; menuUp?: boolean }) {
  const [menu, setMenu] = useState(false);
  const [linking, setLinking] = useState<{ range: Range; value: string } | null>(null);
  const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault(), onPointerDown: (e: React.PointerEvent) => e.preventDefault() };
  const btn = (name: string, title: string, on: boolean, act: () => void, disabled = false) => (
    <button type="button" className={`fmt-btn ${on ? "is-on" : ""}`} title={title} aria-label={title} aria-pressed={on} disabled={disabled} {...keep} onClick={act}>
      <Icon name={name} size={touch ? 18 : 16} />
    </button>
  );
  const current = BLOCKS.find((b) => b.type === state.block) ?? BLOCKS[0];
  if (linking)
    return (
      <form
        className="fmt-link"
        onSubmit={(e) => {
          e.preventDefault();
          const v = linking.value.trim();
          const href = v && !/^[a-z][a-z0-9+.-]*:/i.test(v) ? `https://${v}` : v;
          actions.onLink(href && safeLink(href) ? href : null, linking.range);
          setLinking(null);
        }}
      >
        <Icon name="link" size={15} />
        <input
          autoFocus
          value={linking.value}
          placeholder="Paste or type a link"
          onChange={(e) => setLinking({ ...linking, value: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              actions.onLink(state.link, linking.range);
              setLinking(null);
            }
          }}
        />
        {state.link && btn("x", "Remove the link", false, () => {
          actions.onLink(null, linking.range);
          setLinking(null);
        })}
        {touch && <button type="submit" className="fmt-done">Done</button>}
      </form>
    );
  return (
    <>
      <button type="button" className={`fmt-btn fmt-block ${menu ? "is-open" : ""}`} title="Text style" aria-haspopup="menu" aria-expanded={menu} {...keep} onClick={() => setMenu((m) => !m)}>
        <Icon name={current.icon} size={touch ? 18 : 16} />
        <Icon name="chevron" size={10} />
      </button>
      <i className="fmt-sep" />
      {btn("fmt-b", "Bold", state.bold, () => actions.onInline("bold"))}
      {btn("fmt-i", "Italic", state.italic, () => actions.onInline("italic"))}
      {btn("fmt-s", "Strikethrough", state.strike, () => actions.onInline("strikeThrough"))}
      {btn("fmt-u", "Underline", state.underline, () => actions.onInline("underline"))}
      <i className="fmt-sep" />
      {btn("link", state.link ? "Edit the link" : "Link", !!state.link, () => {
        const sel = getSelection();
        if (sel?.rangeCount) setLinking({ range: sel.getRangeAt(0).cloneRange(), value: state.link ?? "" });
      }, state.collapsed && !state.link)}
      {btn("place", state.place ? "Back to text" : "Place (opens in Google Maps)", state.place, actions.onPlace, state.collapsed)}
      {menu && (
        <div className={`fmt-menu ${menuUp ? "is-up" : ""}`} role="menu">
          {BLOCKS.map((b) => (
            <button
              type="button"
              key={b.type}
              role="menuitem"
              className={`fmt-item ${b.type === state.block ? "is-on" : ""}`}
              {...keep}
              onClick={() => {
                actions.onBlock(b.type);
                setMenu(false);
              }}
            >
              <Icon name={b.icon} size={16} />
              {b.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Desktop: the bar over a selection. */
function FormatBar({ editor, actions }: { editor: React.RefObject<HTMLDivElement | null>; actions: FormatActions }) {
  const [at, setAt] = useState<{ x: number; top: number; bottom: number } | null>(null);
  const [state, setState] = useState<FormatState | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const pointerDown = useRef(false);

  useEffect(() => {
    const el = editor.current;
    if (!el) return;
    let timer = 0;
    const read = () => {
      const sel = getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed || document.activeElement !== el || !el.contains(sel.anchorNode)) {
        if (!bar.current?.contains(document.activeElement)) setAt(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const rects = [...range.getClientRects()].filter((r) => r.width || r.height);
      const first = rects[0] ?? range.getBoundingClientRect();
      const box = range.getBoundingClientRect();
      setAt({ x: rects.length > 1 ? box.left + box.width / 2 : first.left + first.width / 2, top: first.top, bottom: (rects[rects.length - 1] ?? box).bottom });
      setState(readState(el));
    };
    // Not while the mouse is still selecting: the bar comes once the selection is made.
    const onSel = () => {
      clearTimeout(timer);
      if (pointerDown.current) return;
      timer = window.setTimeout(read, 60);
    };
    const down = () => (pointerDown.current = true);
    const up = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      onSel();
    };
    document.addEventListener("selectionchange", onSel);
    el.addEventListener("formatchange", read);
    el.addEventListener("mousedown", down);
    document.addEventListener("mouseup", up);
    const hide = () => setAt(null);
    window.addEventListener("resize", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onSel);
      el.removeEventListener("formatchange", read);
      el.removeEventListener("mousedown", down);
      document.removeEventListener("mouseup", up);
      window.removeEventListener("resize", hide);
    };
  }, [editor]);

  useLayoutEffect(() => {
    const b = bar.current;
    if (!b || !at) return;
    const w = b.offsetWidth;
    const h = b.offsetHeight;
    const left = Math.max(8, Math.min(innerWidth - w - 8, at.x - w / 2));
    const above = at.top - h - 8;
    b.style.left = `${Math.round(left)}px`;
    b.style.top = `${Math.round(above > 8 ? above : at.bottom + 8)}px`;
  });

  if (!at || !state) return null;
  return createPortal(
    <div ref={bar} className="fmt-bar" role="toolbar" aria-label="Formatting">
      <FormatButtons state={state} actions={actions} touch={false} />
    </div>,
    document.body,
  );
}

/**
 * The phone: while the description is being written, its formatting sits in a bar
 * on the keyboard (over the sheet's own row), with undo and a button that puts the
 * keyboard away. Clear of iOS's own menu over a selection.
 */
function KeyboardBar({ editor, actions }: { editor: React.RefObject<HTMLDivElement | null>; actions: FormatActions }) {
  const [state, setState] = useState<FormatState>({ block: "p", bold: false, italic: false, strike: false, underline: false, link: null, place: false, collapsed: true });
  useEffect(() => {
    const el = editor.current;
    if (!el) return;
    let raf = 0;
    const onSel = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const s = readState(el);
        if (s) setState(s);
      });
    };
    onSel();
    document.addEventListener("selectionchange", onSel);
    // A change made from the bar (bold for what is typed next) shows at once.
    el.addEventListener("formatchange", onSel);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", onSel);
      el.removeEventListener("formatchange", onSel);
    };
  }, [editor]);
  const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault(), onPointerDown: (e: React.PointerEvent) => e.preventDefault() };
  return createPortal(
    <div className="kb-bar" role="toolbar" aria-label="Formatting">
      <div className="kb-bar-tools">
        <FormatButtons state={state} actions={actions} touch menuUp />
        <i className="fmt-sep" />
        <button type="button" className="fmt-btn" title="Undo" aria-label="Undo" {...keep} onClick={actions.onUndo}>
          <Icon name="undo" size={18} />
        </button>
      </div>
      <button type="button" className="kb-bar-hide" aria-label="Put the keyboard away" {...keep} onClick={() => editor.current?.blur()}>
        <Icon name="kbdown" size={19} />
      </button>
    </div>,
    document.body,
  );
}
