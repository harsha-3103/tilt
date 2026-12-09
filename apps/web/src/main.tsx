import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { APP_NAME } from "@tilt/core/name";
import { App } from "./App";
import "./style.css";

document.title = `Connect wallet · ${APP_NAME}`;

// wallets={[]}: no hard-coded adapters. The provider finds every installed wallet that speaks
// Wallet Standard (Phantom, Solflare, Backpack, ...). We only sign a message, never send a
// transaction, so the RPC endpoint below is never actually called.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectionProvider endpoint="https://api.mainnet-beta.solana.com">
      <WalletProvider wallets={[]} autoConnect={false}>
        <App />
      </WalletProvider>
    </ConnectionProvider>
  </StrictMode>,
);
