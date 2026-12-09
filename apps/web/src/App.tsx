// The Connect page: pick a wallet -> sign one message -> the extension is signed in.
import { useMemo, useState } from "react";
import { useWallet, type Wallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type MessageSignerWalletAdapter } from "@solana/wallet-adapter-base";
import { APP_NAME } from "@tilt/core/name";
import { extensionReachable, handToExtension, shortAddress, signIn } from "./connect";

type Step =
  | { kind: "pick" }
  | { kind: "busy"; text: string }
  | { kind: "done"; wallet: string }
  | { kind: "error"; text: string };

const INSTALLED = [WalletReadyState.Installed, WalletReadyState.Loadable];

/** Phantom first (most of our traders use it), then the rest alphabetically. */
export function orderWallets(wallets: Wallet[]): Wallet[] {
  return wallets
    .filter((w) => INSTALLED.includes(w.readyState))
    .sort((a, b) => {
      const pa = a.adapter.name === "Phantom" ? 0 : 1;
      const pb = b.adapter.name === "Phantom" ? 0 : 1;
      return pa - pb || a.adapter.name.localeCompare(b.adapter.name);
    });
}

export function App() {
  const { wallets, select } = useWallet();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const installed = useMemo(() => orderWallets(wallets), [wallets]);
  const hasExtension = extensionReachable();

  async function connectWith(w: Wallet) {
    // We talk to the adapter directly: select() only tells the provider which wallet is current,
    // and calling connect() through the hook right after select() would still see the old one.
    select(w.adapter.name);
    const adapter = w.adapter as MessageSignerWalletAdapter;
    try {
      setStep({ kind: "busy", text: `Opening ${w.adapter.name}…` });
      if (!adapter.connected) await adapter.connect();
      const address = adapter.publicKey?.toBase58();
      if (!address) throw new Error(`${w.adapter.name} didn't share an address.`);
      if (typeof adapter.signMessage !== "function") throw new Error(`${w.adapter.name} can't sign messages.`);

      setStep({ kind: "busy", text: `Approve the sign-in message in ${w.adapter.name}. It's free and sends nothing.` });
      const { token } = await signIn(address, (m) => adapter.signMessage(m));

      setStep({ kind: "busy", text: `Handing your session to the ${APP_NAME} extension…` });
      const { wallet } = await handToExtension(token);
      setStep({ kind: "done", wallet });
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      setStep({ kind: "error", text: /reject|denied|cancel/i.test(text) ? "You cancelled in the wallet. Nothing was signed." : text });
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-50 p-6 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <p className="text-xs font-semibold uppercase tracking-widest text-zinc-500">{APP_NAME}</p>
        <h1 className="mt-1 text-xl font-semibold">Connect your wallet</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Sign one message to prove the wallet is yours. No transaction, no fee. {APP_NAME} reads your Jupiter
          positions to check trades against your rules.
        </p>

        {!hasExtension && step.kind !== "done" && (
          <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
            The {APP_NAME} extension isn't installed in this browser yet. Install it, then reload this page.
          </p>
        )}

        <div className="mt-5">
          {step.kind === "pick" || step.kind === "error" ? (
            <WalletList wallets={installed} disabled={!hasExtension} onPick={connectWith} />
          ) : step.kind === "busy" ? (
            <p className="flex items-center gap-3 text-sm">
              <span className="size-4 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-900 dark:border-zinc-700 dark:border-t-zinc-100" />
              {step.text}
            </p>
          ) : (
            <div className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
              <p className="font-medium">Connected as {shortAddress(step.wallet)}</p>
              <p className="mt-1">You can close this tab and go back to jup.ag.</p>
            </div>
          )}
          {step.kind === "error" && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{step.text}</p>}
        </div>
      </div>
    </main>
  );
}

function WalletList({ wallets, disabled, onPick }: { wallets: Wallet[]; disabled: boolean; onPick: (w: Wallet) => void }) {
  if (wallets.length === 0) {
    return (
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        No Solana wallet found. Install{" "}
        <a className="underline" href="https://phantom.com/download" target="_blank" rel="noreferrer">
          Phantom
        </a>
        , Solflare or Backpack, then reload this page.
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {wallets.map((w) => (
        <li key={w.adapter.name}>
          <button
            disabled={disabled}
            onClick={() => onPick(w)}
            className="flex w-full items-center gap-3 rounded-xl border border-zinc-200 px-4 py-3 text-left text-sm font-medium transition hover:border-zinc-400 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:hover:border-zinc-500 dark:hover:bg-zinc-800"
          >
            <img src={w.adapter.icon} alt="" className="size-6 rounded-md" />
            {w.adapter.name}
          </button>
        </li>
      ))}
    </ul>
  );
}
