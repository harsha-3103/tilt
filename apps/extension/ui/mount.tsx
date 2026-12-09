// Puts our cards on jup.ag inside a CLOSED shadow root: the page's scripts can't read or click
// them, and neither side's CSS leaks into the other. One card at a time; a new one replaces the old.
import { createRoot, type Root } from "react-dom/client";
import css from "./styles.css?inline";
import { Card, type CardSpec } from "./cards";

let root: Root | undefined;

function ensureRoot(): Root {
  if (root) return root;
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = css;
  const mount = document.createElement("div");
  mount.className = "font-sans antialiased";
  shadow.append(style, mount);
  // jup.ag listens for keys (shortcuts); keep typing in our reason box from reaching it.
  for (const t of ["keydown", "keyup", "keypress"]) host.addEventListener(t, (e) => e.stopPropagation());
  (document.body ?? document.documentElement).appendChild(host);
  root = createRoot(mount);
  return root;
}

export function showCard(spec: CardSpec): void {
  ensureRoot().render(<Card key={Date.now()} spec={spec} onClose={hideCard} />);
}

export function hideCard(): void {
  root?.render(null);
}
