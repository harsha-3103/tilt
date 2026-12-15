// The frame every extension screen sits in, in the popup and in Chrome's side panel alike:
// the header (tilted-T logo left; side panel, "⋯" and Sign out right), then the content.
//   popup:     420 px wide, grows with its content up to 600 px tall, then the content scrolls
//   sidepanel: the panel's full width and height (Chrome lets the trader drag it 320-700 px)
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { browser } from "wxt/browser";
import { Mark } from "../brand";
import { APP_NAME } from "@tilt/core/name";
import { Button, IconButton, Menu, type MenuItem } from "../kit";

export type Place = "popup" | "sidepanel";
/** Where this screen is drawn. The side panel gets roomier spacing and opens replays inline. */
export const PlaceContext = createContext<Place>("popup");
export const usePlace = () => useContext(PlaceContext);

/**
 * Opens the side panel in this window, then closes the popup. Chrome only allows it straight from a
 * click, so the window id is looked up beforehand (useWindowId) and open() is the first await.
 */
export function openSidePanel(windowId: number | undefined, then?: () => void) {
  const panel = (browser as { sidePanel?: { open: (o: { windowId: number }) => Promise<void> } }).sidePanel;
  if (!panel || windowId === undefined) return;
  void panel
    .open({ windowId })
    .then(() => {
      then?.();
      window.close();
    })
    .catch(() => {});
}

export function useWindowId(): number | undefined {
  const [id, setId] = useState<number>();
  useEffect(() => {
    void browser.windows
      ?.getCurrent?.()
      .then((w) => setId(w.id))
      .catch(() => {});
  }, []);
  return id;
}

export function Shell({ place, menu = [], onSignOut, children }: { place: Place; menu?: MenuItem[]; onSignOut?: () => void; children: ReactNode }) {
  const windowId = useWindowId();
  const [signingOut, setSigningOut] = useState(false);
  const frame = place === "popup" ? "w-[420px] max-h-[600px]" : "h-screen w-full";
  return (
    <PlaceContext.Provider value={place}>
      <div className={`flex flex-col bg-canvas font-sans text-body text-ink antialiased ${frame}`}>
        <header className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-3 py-2">
          <span className="mr-auto inline-flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Mark className="size-6" />
            {APP_NAME}
          </span>
          {place === "popup" && (
            <IconButton label="Open in side panel" onClick={() => openSidePanel(windowId)} disabled={windowId === undefined}>
              <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
                <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10 3v10" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </IconButton>
          )}
          {menu.length > 0 && <Menu items={menu} />}
          {onSignOut && (
            <Button
              kind="quiet"
              size="sm"
              busy={signingOut}
              onClick={() => {
                setSigningOut(true);
                onSignOut();
              }}
            >
              Sign out
            </Button>
          )}
        </header>
        <div className={`min-h-0 flex-1 overflow-y-auto ${place === "popup" ? "p-4" : "p-4 sm:p-6"}`}>
          {/* A wide side panel keeps a comfortable line length. */}
          <div className="mx-auto w-full max-w-[640px]">{children}</div>
        </div>
      </div>
    </PlaceContext.Provider>
  );
}
