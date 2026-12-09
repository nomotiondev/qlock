import { useEffect, useState } from "react";
import { SafePanel, useSession } from "./components/SafePanel";
import { Chains, digestToDigits } from "./components/Chains";
import { BRAND, CLUSTER, explorer } from "./config";
import { short } from "./lib/meta";
import { digestParts } from "./lib/wots";

function Logo({ size = 22 }: { size?: number }) {
  return <img src="/logo.svg" width={size} height={size} alt="" />;
}

/** Large demo of the signature object: real digests of a rolling message. */
function ChainsDemo() {
  const [d, setD] = useState<number[] | null>(null);
  useEffect(() => {
    let i = 0;
    const t = setInterval(() => {
      i++;
      if (i % 2 === 0) setD(null);
      else setD(digestToDigits(digestParts([new TextEncoder().encode("qlock-demo-" + i)])));
    }, 2600);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="demo">
      <Chains digits={d} height={220} />
      <div className="demo-cap">
        <span className={"state" + (d ? " signing" : " sealed")}>
          <i />
          {d ? "Unlock: one-time signature" : "Sealed"}
        </span>
        <span className="muted">{d ? "Each marker shows how deep the key opens its chain" : "Only the top of each chain is public"}</span>
      </div>
    </div>
  );
}

const FAQ: [string, string][] = [
  [
    "What if I lose my 24 words?",
    "The vault stays locked forever. The words are made in your browser and never sent anywhere, so nobody can recover them for you, us included. Download the key file and keep a copy offline.",
  ],
  [
    "Why is there no wallet to connect?",
    "A normal wallet is the thing a quantum computer would break. Your Safe Wallet is created from your 24 words in your browser, and only a one-time hash-based signature from those words can open the vault.",
  ],
  [
    "What is the deposit address?",
    "A regular Solana address made from the same 24 words, so any exchange or wallet can send to it. Assets wait there until you tap Seal. Keep about 0.01 SOL there: it pays network fees.",
  ],
  [
    "Why does the key change after every send?",
    "Winternitz signatures are one-time. Each send signs once, then the vault re-seals under the next key, derived from the same 24 words. Qlock tracks this for you.",
  ],
  ["Which assets can I seal?", "SOL and any Solana token, including Token-2022 tokens."],
  [
    "What does it cost?",
    "Only Solana network costs, paid from your deposit address. Opening the vault reserves about 0.0014 SOL, and the first seal of each token reserves about 0.002 SOL for its token account.",
  ],
  [
    "What runs under the hood?",
    "The vault is WinterWallet, Blueshift's open-source Winternitz program, live on Solana mainnet. It has not had a formal audit yet and its maintainers hold its upgrade key, so start with amounts you are comfortable with.",
  ],
];

export default function App() {
  const sess = useSession();
  const [copied, setCopied] = useState(false);
  return (
    <div className="page">
      <header className="top">
        <a className="brand" href="#">
          <Logo />
          <span>Qlock</span>
        </a>
        <nav>
          <a href="#how">How it works</a>
          <a href="#why">Why</a>
          <a href="#faq">FAQ</a>
        </nav>
        <div className="top-r">
          {BRAND.ca && (
            <button
              className="ca mono"
              onClick={() => {
                navigator.clipboard?.writeText(BRAND.ca);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              title="Copy contract address"
            >
              {copied ? "CA copied" : `${BRAND.ticker} ${short(BRAND.ca)}`}
            </button>
          )}
          {sess.session ? (
            <a className="btn sm" href="#app" title="Your vault">
              <span className="dot" />
              <span className="mono">{short(sess.session.vault.toBase58())}</span>
            </a>
          ) : (
            <a className="btn sm" href="#app">
              Open Qlock
            </a>
          )}
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="dot" /> Quantum-resistant vault for Solana
          </div>
          <h1>Lock your Solana tokens where quantum computers can't reach.</h1>
          <p className="sub">A Safe Wallet guarded by hash-based signatures. Your 24 words open it, no wallet to connect.</p>
          <ul className="proof">
            <li>
              <Glyph k="chain" />
              Opened only by one-time hash-chain signatures
            </li>
            <li>
              <Glyph k="key" />
              No wallet to connect: your 24 words are the key
            </li>
            <li>
              <Glyph k="code" />
              Open-source vault program, live on mainnet
            </li>
          </ul>
        </div>
        <div className="hero-app" id="app">
          <SafePanel {...sess} />
        </div>
      </section>

      <section className="how" id="how">
        <h2>Three steps. That's all.</h2>
        <div className="steps">
          <div className="step">
            <span className="n mono">01</span>
            <h3>Create your Safe Wallet</h3>
            <p>Save your 24 words. They are your login and the only way in.</p>
          </div>
          <div className="step">
            <span className="n mono">02</span>
            <h3>Deposit and seal</h3>
            <p>Send SOL or any token to your address, then tap Seal.</p>
          </div>
          <div className="step">
            <span className="n mono">03</span>
            <h3>Send anytime</h3>
            <p>Your key signs once, funds go where you want, the vault re-seals with a fresh key.</p>
          </div>
        </div>
      </section>

      <section className="why" id="why">
        <div className="why-copy">
          <h2>Every Solana address is a public key.</h2>
          <p>
            Your wallet is secured by an elliptic curve. A large enough quantum computer running Shor's algorithm could work backwards from your
            address to your private key.
          </p>
          <p>
            A Qlock vault is opened by a Winternitz signature built from 24 SHA-256 hash chains. Hash functions have no curve to solve, which is
            why hash-based signatures are the standard answer for the quantum era.
          </p>
          <div className="compare">
            <div>
              <div className="lbl">Your wallet</div>
              <b>Ed25519 curve</b>
              <span className="muted">Exposed to Shor's algorithm</span>
            </div>
            <div className="on">
              <div className="lbl">Your Qlock vault</div>
              <b>SHA-256 hash chains</b>
              <span>Quantum-resistant by design</span>
            </div>
          </div>
        </div>
        <ChainsDemo />
      </section>

      <section className="faq" id="faq">
        <h2>Questions</h2>
        <div className="qa">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="cta">
        <Logo size={40} />
        <h2>Seal it before you need to.</h2>
        <a className="btn primary" href="#app">
          Open Qlock
        </a>
      </section>

      <footer className="foot">
        <div className="brand">
          <Logo size={18} />
          <span>Qlock</span>
          <span className="muted">{BRAND.ticker}</span>
        </div>
        <div className="foot-links">
          <a href={explorer("address", BRAND.program)} target="_blank" rel="noreferrer">
            Vault program
          </a>
          <a href={BRAND.github} target="_blank" rel="noreferrer">
            Source code
          </a>
          <a href="https://github.com/blueshift-gg/winterwallet" target="_blank" rel="noreferrer">
            WinterWallet by Blueshift (MIT)
          </a>
          {BRAND.ca && (
            <a href={"https://pump.fun/coin/" + BRAND.ca} target="_blank" rel="noreferrer">
              {BRAND.ticker} on pump.fun
            </a>
          )}
          {BRAND.x && (
            <a href={BRAND.x} target="_blank" rel="noreferrer">
              X
            </a>
          )}
          {CLUSTER === "devnet" && <span className="net">devnet</span>}
        </div>
      </footer>
    </div>
  );
}

function Glyph({ k }: { k: "chain" | "key" | "code" }) {
  return (
    <svg className="glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      {k === "chain" && (
        <>
          <path d="M5 2v12M11 2v12" strokeLinecap="round" />
          <circle cx="5" cy="4.5" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="11" cy="9.5" r="1.6" fill="currentColor" stroke="none" />
        </>
      )}
      {k === "key" && (
        <>
          <circle cx="5.5" cy="8" r="3" />
          <path d="M8.5 8H14M12 8v2.5" strokeLinecap="round" />
        </>
      )}
      {k === "code" && <path d="M6 4L2 8l4 4M10 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}
