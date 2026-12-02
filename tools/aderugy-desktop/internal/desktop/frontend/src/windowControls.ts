/**
 * The frameless window's buttons. Wails injects `window.runtime` into the
 * page; in a browser (`go run ./cmd/devwindow`, `npm run dev`) it isn't
 * there and the title bar draws no window buttons.
 */

type WailsRuntime = {
  WindowMinimise(): void;
  WindowToggleMaximise(): void;
  WindowIsMaximised(): Promise<boolean>;
};

const runtime = (): WailsRuntime | undefined => (window as unknown as { runtime?: WailsRuntime }).runtime;

export const inDesktopWindow = () => runtime() !== undefined;
export const minimise = () => runtime()?.WindowMinimise();
export const toggleMaximise = () => runtime()?.WindowToggleMaximise();
export const isMaximised = async () => (await runtime()?.WindowIsMaximised()) ?? false;

/** Like the system close: hidden in the tray, the bridge keeps running. */
export const hideWindow = () => fetch("/app/window/hide", { method: "POST" }).catch(() => {});
