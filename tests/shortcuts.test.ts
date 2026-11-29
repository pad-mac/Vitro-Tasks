import { describe, expect, it } from "vitest";
import { comboFromEvent, globalComboFromEvent, parseShortcuts, showGlobalCombo } from "../src/lib/shortcuts";

const ev = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }) as KeyboardEvent;

describe("comboFromEvent", () => {
  it("names plain keys, digits and modifier combos", () => {
    expect(comboFromEvent(ev("a", "KeyA"))).toBe("A");
    expect(comboFromEvent(ev("!", "Digit1", { shiftKey: true }))).toBe("Shift+1");
    expect(comboFromEvent(ev("Tab", "Tab", { ctrlKey: true }))).toBe("Ctrl+Tab");
    expect(comboFromEvent(ev("Tab", "Tab", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+Tab");
    expect(comboFromEvent(ev(" ", "Space", { ctrlKey: true }))).toBe("Ctrl+Space");
    expect(comboFromEvent(ev("Control", "ControlLeft", { ctrlKey: true }))).toBeNull();
  });
  it("keeps the letter the keyboard layout produces", () => {
    // German layout: the key labelled Z sits where US has Y.
    expect(comboFromEvent(ev("z", "KeyY"))).toBe("Z");
  });
});

describe("parseShortcuts", () => {
  it("fills in defaults and survives bad data", () => {
    expect(parseShortcuts('{"calWeek":"Ctrl+W"}')).toMatchObject({ calWeek: "Ctrl+W", calMonth: "M", switchLayer: "Ctrl+Tab" });
    expect(parseShortcuts("{nope").addTask).toBe("A");
  });
});

describe("global shortcuts recorded from the keys pressed", () => {
  const ev = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) =>
    ({ code, key: "", ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta }) as KeyboardEvent;
  it("names keys as the system registers them, the Windows key as Super", () => {
    expect(globalComboFromEvent(ev("Space", { ctrl: true }))).toBe("Ctrl+Space");
    expect(globalComboFromEvent(ev("KeyV", { ctrl: true, alt: true }))).toBe("Ctrl+Alt+V");
    expect(globalComboFromEvent(ev("KeyK", { shift: true, meta: true }))).toBe("Shift+Super+K");
    expect(globalComboFromEvent(ev("Digit3", { alt: true }))).toBe("Alt+3");
    expect(globalComboFromEvent(ev("ArrowUp", { ctrl: true, shift: true }))).toBe("Ctrl+Shift+Up");
    expect(globalComboFromEvent(ev("F13"))).toBe("F13");
    expect(showGlobalCombo("Shift+Super+K")).toBe("Shift+Win+K");
  });
  it("takes no key alone, no modifier alone, and no key a global shortcut cannot hold", () => {
    expect(globalComboFromEvent(ev("KeyA"))).toBeNull();
    expect(globalComboFromEvent(ev("F5"))).toBeNull();
    expect(globalComboFromEvent(ev("ControlLeft", { ctrl: true }))).toBeNull();
    expect(globalComboFromEvent(ev("MetaLeft", { meta: true }))).toBeNull();
    expect(globalComboFromEvent(ev("IntlBackslash", { ctrl: true }))).toBeNull();
  });
});
