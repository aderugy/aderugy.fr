/**
 * A second window showing part of the page: React renders `children` into a
 * popup (window.open) through a portal, so it stays one React tree with the
 * page. State, handlers and data are the page's own, both windows always agree,
 * and nothing goes through Go.
 *
 * Wails v2 has a single window: the Go side handles WebView2's
 * NewWindowRequested (internal/desktop/popout_windows.go) and gives the popup
 * a plain window of its own, without WebView2's address bar (if that fails,
 * WebView2's own popup window, in the same profile). The popup is about:blank (same origin as the page); it can't load
 * the app's files (the asset server answers the main webview only), so the
 * page's stylesheets are copied in as text, and the theme (data-theme on
 * <html>) is mirrored.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

function copyStyles(from: Document, to: Document) {
  to.head.querySelectorAll("style[data-popout]").forEach((s) => s.remove());
  for (const sheet of Array.from(from.styleSheets)) {
    let css = "";
    try {
      css = Array.from(sheet.cssRules)
        .map((r) => r.cssText)
        .join("\n");
    } catch {
      continue; // a sheet of another origin: none in the window
    }
    const style = to.createElement("style");
    style.dataset.popout = "";
    style.textContent = css;
    to.head.appendChild(style);
  }
}

function mirrorRoot(from: Document, to: Document) {
  const a = from.documentElement;
  const b = to.documentElement;
  b.className = a.className;
  b.lang = a.lang;
  if (a.dataset.theme) b.dataset.theme = a.dataset.theme;
  else delete b.dataset.theme;
}

export function Popout({
  name,
  title,
  width = 900,
  height = 760,
  onClose,
  onKey,
  raise = 0,
  children,
}: {
  /** The window's name: the same name reuses an open window. */
  name: string;
  title: string;
  width?: number;
  height?: number;
  /** The window was closed (its close button, or it couldn't open). */
  onClose: () => void;
  /** Keys pressed in the window, outside text fields. */
  onKey?: (e: KeyboardEvent) => void;
  /** Bump to bring the window to the front. */
  raise?: number;
  children: ReactNode;
}) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const win = useRef<Window | null>(null);
  const closeRef = useRef(onClose);
  const keyRef = useRef(onKey);
  useEffect(() => {
    closeRef.current = onClose;
    keyRef.current = onKey;
  });

  useEffect(() => {
    const left = Math.max(0, window.screenX + window.outerWidth - width - 40);
    const top = Math.max(0, window.screenY + 60);
    const w = window.open("", name, `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
    if (!w) {
      closeRef.current();
      return;
    }
    win.current = w;
    const doc = w.document;
    doc.title = title;
    if (!doc.querySelector("meta[charset]")) {
      const meta = doc.createElement("meta");
      meta.setAttribute("charset", "utf-8");
      doc.head.appendChild(meta);
    }
    copyStyles(document, doc);
    mirrorRoot(document, doc);
    doc.body.replaceChildren();
    doc.body.style.margin = "0";
    const el = doc.createElement("div");
    el.style.height = "100%";
    doc.body.appendChild(el);
    setRoot(el);

    // The theme and the styles follow the page (Vite adds sheets in dev).
    const themeObs = new MutationObserver(() => mirrorRoot(document, doc));
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "lang"] });
    const styleObs = new MutationObserver(() => copyStyles(document, doc));
    styleObs.observe(document.head, { childList: true, subtree: true, characterData: true });

    // Closed by its own button: reported to the page. Closed by the page
    // (unmount): no report.
    let closing = false;
    const onUnload = () => {
      if (closing) return;
      closing = true;
      closeRef.current();
    };
    w.addEventListener("pagehide", onUnload);
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      keyRef.current?.(e);
    };
    w.addEventListener("keydown", onKeyDown);
    // Closed some other way (the window torn down without pagehide): noticed.
    const poll = window.setInterval(() => {
      if (w.closed) onUnload();
    }, 500);
    // The page going away (reload, quit) takes its window with it.
    const onPageUnload = () => w.close();
    window.addEventListener("pagehide", onPageUnload);
    return () => {
      closing = true;
      window.clearInterval(poll);
      themeObs.disconnect();
      styleObs.disconnect();
      w.removeEventListener("pagehide", onUnload);
      w.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pagehide", onPageUnload);
      w.close();
      win.current = null;
      setRoot(null);
    };
  }, [name, width, height]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (win.current) win.current.document.title = title;
  }, [title]);
  useEffect(() => {
    if (raise) win.current?.focus();
  }, [raise]);

  return root ? createPortal(children, root) : null;
}
