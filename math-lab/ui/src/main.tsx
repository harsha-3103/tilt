import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { MarketPage } from "./pages/Market";
import { SpecPage } from "./pages/Spec";
import { WalletPage } from "./pages/Wallet";
import { DiscoveryPage } from "./pages/Discovery";
import { SimsPage } from "./pages/Sims";

const PAGES = [
  { id: "market", label: "1 · Market", ready: true },
  { id: "wallet", label: "2 · Wallet", ready: true },
  { id: "discovery", label: "3 · Discovery", ready: true },
  { id: "sims", label: "4 · Simulations", ready: true },
  { id: "spec", label: "5 · Spec coverage", ready: true },
] as const;

function App() {
  const [page, setPage] = useState(() => location.hash.slice(1) || "market");
  useEffect(() => {
    const on = () => setPage(location.hash.slice(1) || "market");
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return (
    <>
      <header className="top">
        <h1>Tilt Math Lab · spec v3-minimal</h1>
        <nav className="tabs">
          {PAGES.map((p) => (
            <button key={p.id} className={page === p.id ? "on" : ""} disabled={!p.ready} title={p.ready ? "" : "Built in a later stage"} onClick={() => (location.hash = p.id)}>
              {p.label}
            </button>
          ))}
        </nav>
      </header>
      {page === "spec" ? <SpecPage /> : page === "wallet" ? <WalletPage /> : page === "discovery" ? <DiscoveryPage /> : page === "sims" ? <SimsPage /> : <MarketPage />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
