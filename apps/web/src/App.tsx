// The Connect page: pick a wallet -> sign one message -> the extension is signed in.
import { useMemo, useState } from "react";
import { useWallet, type Wallet } from "@solana/wallet-adapter-react";
import { WalletReadyState, type MessageSignerWalletAdapter } from "@solana/wallet-adapter-base";
import { APP_NAME } from "@tilt/core/name";
import { Wordmark } from "../../extension/ui/brand";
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
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-zinc-50 p-6 font-sans text-zinc-900 antialiased dark:bg-zinc-950 dark:text-zinc-100">
      <Wordmark className="text-base" />
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <h1 className="text-xl font-semibold tracking-tight">Connect your wallet</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Sign one message to prove the wallet is yours. {APP_NAME} then reads your Jupiter positions to check trades against your rules.
        </p>
        <ul className="mt-3 flex flex-col gap-1 text-xs text-zinc-600 dark:text-zinc-400">
          {["No transaction, no fee", "Nothing moves from your wallet", "Sign out any time from the extension"].map((t) => (
            <li key={t} className="flex items-center gap-2">
              <span aria-hidden="true" className="text-emerald-700 dark:text-emerald-400">
                ✓
              </span>
              {t}
            </li>
          ))}
        </ul>

        {!hasExtension && step.kind !== "done" && (
          <p role="alert" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
            The {APP_NAME} extension isn't installed in this browser yet. Install it, then reload this page.
          </p>
        )}

        <div className="mt-5">
          {step.kind === "pick" || step.kind === "error" ? (
            <WalletList wallets={installed} disabled={!hasExtension} onPick={connectWith} />
          ) : step.kind === "busy" ? (
            <p role="status" className="flex items-center gap-3 text-sm">
              <span aria-hidden="true" className="size-4 shrink-0 animate-spin rounded-full border-2 border-accent-200 border-t-accent-600 dark:border-accent-950 dark:border-t-accent-400" />
              {step.text}
            </p>
          ) : (
            <div role="status" className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
              <p className="font-medium">✓ Connected as {shortAddress(step.wallet)}</p>
              <p className="mt-1">You can close this tab and go back to jup.ag.</p>
            </div>
          )}
          {step.kind === "error" && (
            <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
              {step.text}
            </p>
          )}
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
        <a className="font-medium text-accent-600 underline dark:text-accent-400" href="https://phantom.com/download" target="_blank" rel="noreferrer">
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
            className="flex w-full items-center gap-3 rounded-xl border border-zinc-200 px-4 py-3 text-left text-sm font-medium transition hover:border-accent-400 hover:bg-accent-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:hover:border-accent-500 dark:hover:bg-accent-950/40"
          >
            <img src={w.adapter.icon} alt="" className="size-6 rounded-md" />
            <span className="flex-1">{w.adapter.name}</span>
            <span aria-hidden="true" className="text-zinc-400">
              →
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
