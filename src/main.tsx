// Inter as a variable font with both its axes, weight and optical size (small text and titles
// each get the shapes drawn for their size), and its real italics.
import "@fontsource-variable/inter/opsz.css";
import "@fontsource-variable/inter/opsz-italic.css";
import { applyFonts } from "./lib/fonts";
import "./styles.css";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { QuickAdd } from "./QuickAdd";
import { seedDemo } from "./lib/demo";
import { hasNative, postNative } from "./lib/native";
import { refreshBackdrop } from "./lib/backdrop";
import { isMobile, isTauri, windowLabel } from "./lib/platform";

import { useStore } from "./store";
import { openLink, startWidgetBridge, widgetSnapshot } from "./lib/widgetBridge";

const isQuickAdd = windowLabel() === "quickadd";
if (isMobile) document.documentElement.classList.add("is-mobile");
// iOS app: the bar, the task menu and the keyboard are native.
if (hasNative()) document.documentElement.classList.add("is-native");

// The on-screen keyboard: how much of the window it covers, for sheets that sit on top of it.
// `kb-up`: the keyboard is up, whether the web view was shortened above it
// (the iOS app) or the keyboard lies over it (--kb): sheets on top of it drop
// their home-indicator padding, so the row above the keyboard is evenly padded.
if (isMobile && window.visualViewport) {
  const vv = window.visualViewport;
  const onResize = () => {
    const kb = Math.max(0, innerHeight - vv.height - vv.offsetTop);
    const root = document.documentElement;
    root.style.setProperty("--kb", `${kb}px`);
    root.classList.toggle("kb-up", kb > 60 || innerHeight < screen.height - 120);
  };
  vv.addEventListener("resize", onResize);
  vv.addEventListener("scroll", onResize);
  window.addEventListener("resize", onResize);
  // The iOS app resizes the web view at the start of the keyboard's slide, so
  // whatever sits on the keyboard jumped to where it will end (behind the
  // keyboard while it still slides away: the editor "flashed"). It is moved
  // back and follows the keyboard instead. Runs before the frame is painted.
  let lastH = innerHeight;
  // The page's own height without the keyboard. While a sheet (an overlay) is being written in,
  // the page under it keeps that height: the calendar's rows and the lists do not squeeze (nor
  // lay out again) because the keyboard came; it covers that part of the page anyway.
  let fullH = innerHeight;
  const pinPage = () => {
    const root = document.documentElement;
    if (innerHeight >= fullH - 80) {
      fullH = innerHeight;
      root.classList.remove("pin-h");
      return;
    }
    if (document.activeElement?.closest(".m-sheet, .m-task-sheet") || root.classList.contains("pin-h")) {
      root.style.setProperty("--app-h", `${fullH}px`);
      root.classList.add("pin-h");
    }
  };
  window.addEventListener("resize", () => {
    pinPage();
    const d = innerHeight - lastH;
    lastH = innerHeight;
    if (Math.abs(d) < 120) return;
    // A sheet still on its way in (the quick add) rises on its own once the keyboard is there.
    const riders = document.querySelectorAll<HTMLElement>(".m-task-sheet:not(.is-full):not(.is-closing), .m-sheet.is-open:not(.is-rising), .m-task-sheet.is-full .detail-bar");
    for (const el of riders) el.animate([{ translate: `0 ${-d}px` }, { translate: "0 0" }], { duration: 280, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  });
  document.addEventListener("visibilitychange", () => setTimeout(onResize, 50));
  onResize();
}

// Leaving the app while writing: iOS takes the keyboard away but leaves the
// field focused, and coming back the editor sat there stuck (bar down, no
// keyboard, a tap on the field did nothing). The writing ends instead; a tap
// starts it again. Text is kept (every field saves on blur).
if (isMobile) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    const a = document.activeElement as HTMLElement | null;
    if (a?.matches("input, textarea, [contenteditable='true']")) a.blur();
  });
}

// iOS: if the web view is ever left short without a keyboard (the keyboard
// went away without the usual notice), ask the native side to fit it again.
if (isMobile) {
  const check = () => {
    const typing = document.activeElement?.matches("input, textarea, [contenteditable='true']");
    if (!typing && innerHeight < screen.height - 40) postNative({ type: "fit" });
  };
  document.addEventListener("focusout", () => setTimeout(check, 500));
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && setTimeout(check, 300));
  window.addEventListener("resize", () => setTimeout(check, 800));
}

function Root() {
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && mq.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      // The native parts (bar, menus, keyboard) follow the app's theme.
      if (isMobile) {
        const css = getComputedStyle(document.documentElement);
        postNative({ type: "theme", dark: theme === "system" ? null : dark, bg: css.getPropertyValue("--bg").trim(), raised: css.getPropertyValue("--raised").trim() });
        refreshBackdrop();
      }
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
  return isQuickAdd ? <QuickAdd /> : <App />;
}

void useStore
  .getState()
  .init()
  .then(async () => {
    // Browser preview only: `?demo` fills an empty database with sample data.
    if (!isTauri() && new URLSearchParams(location.search).has("demo")) {
      await seedDemo();
      // (The sample's completed tasks are not something to undo.)
      useStore.setState({ undo: null });
      // For the scripted checks of the preview.
      (window as unknown as { __store: typeof useStore }).__store = useStore;
      (window as unknown as { __openLink: typeof openLink }).__openLink = openLink;
      (window as unknown as { __widgetSnapshot: typeof widgetSnapshot }).__widgetSnapshot = widgetSnapshot;
    }
    // Fonts of your own, and again whenever the settings change (one synced from elsewhere too).
    applyFonts(useStore.getState().settings);
    useStore.subscribe((st, prev) => {
      if (st.settings !== prev.settings) applyFonts(st.settings);
    });
    // iOS: the home screen widgets' snapshot, their ticks and their links.
    void startWidgetBridge();
    // Coming back to the app (phone unlocked, window shown again) pulls changes.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && windowLabel() === "main") void useStore.getState().syncNow();
    });
    // Only the main desktop window owns the global shortcut and the update checks.
    if (windowLabel() === "main" && isTauri() && !isMobile) {
      // Register the saved shortcut from here so a failure (shortcut already
      // taken by another program) becomes visible in the app.
      const { shortcut, setShortcut, showShortcut, setShowShortcut } = useStore.getState();
      void setShortcut(shortcut).then(() => (showShortcut ? setShowShortcut(showShortcut) : undefined));
      // Look for a newer release shortly after start, then every six hours.
      const { checkUpdate } = useStore.getState();
      setTimeout(() => void checkUpdate(), 5000);
      setInterval(() => void checkUpdate(), 6 * 60 * 60 * 1000);
      // Calendar files opened with the app (at its start, or while it runs): each asks for its list in turn.
      void takeOpenedFiles();
    }
  });

/** Calendar files (.ics) the desktop app was opened with: the page shows one at a time. */
async function takeOpenedFiles() {
  const { listen } = await import("@tauri-apps/api/event");
  const { invoke } = await import("@tauri-apps/api/core");
  const queue: { name: string; text: string }[] = [];
  const next = () => {
    const st = useStore.getState();
    if (!st.icsFile && queue.length) st.openIcsFile(queue.shift()!);
  };
  useStore.subscribe((st, prev) => {
    if (prev.icsFile && !st.icsFile) next();
  });
  const take = async () => {
    queue.push(...(await invoke<{ name: string; text: string }[]>("take_opened_files").catch(() => [])));
    next();
  };
  await listen("vitro:files", () => void take());
  await take();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// The web version (added to the home screen): its files are kept on the phone by a service
// worker (vite.config.ts), so it starts without waiting for the network; and the browser is
// asked to keep its data rather than clear it when space runs low. Not in the apps, not in
// the demo preview.
if (!isTauri() && import.meta.env.PROD && !new URLSearchParams(location.search).has("demo")) {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => void navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
  void navigator.storage?.persist?.().catch(() => false);
}
