// DEV ONLY. ?place=sidepanel  ?state=signedout|norules|loading  ?dark=1  ?w=360 (side panel width)
import { createRoot } from "react-dom/client";
import { Popup } from "../../extension/entrypoints/popup/Popup";
import "./style.css";

const q = new URLSearchParams(location.search);
const place = q.get("place") === "sidepanel" ? "sidepanel" : "popup";
if (q.get("dark")) document.documentElement.classList.add("tilt-dark");
document.body.className = "bg-zinc-500/30 p-6";
const width = q.get("w") ?? "420";
createRoot(document.getElementById("root")!).render(
  <div className={place === "sidepanel" ? "h-[760px] overflow-hidden rounded-lg shadow-xl" : "inline-block overflow-hidden rounded-lg shadow-xl"} style={place === "sidepanel" ? { width: `${width}px` } : undefined}>
    <Popup place={place} />
  </div>,
);
