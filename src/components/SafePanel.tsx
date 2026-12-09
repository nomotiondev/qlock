import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import QRCode from "qrcode";
import { Chains, digestToDigits } from "./Chains";
import { QlockKey, isValidMnemonic, newMnemonic, normalizeMnemonic, toHex } from "../lib/wots";
import {
  type Holding,
  NATIVE,
  buildUnlock,
  createVaultIx,
  findPosition,
  fmtAmount,
  holdingsOf,
  lockIxs,
  parseAmount,
  readVault,
  sendAndConfirm,
  vaultFromKey,
} from "../lib/vault";
import { metaOf, short, useMeta } from "../lib/meta";
import { CLUSTER, conn, explorer } from "../config";

/** SOL kept at the deposit address to pay network fees and token-account rent. */
const FEE_RESERVE = 10_000_000n; // 0.01 SOL
const SS = "qlock.session";

type Session = {
  key: QlockKey;
  phrase: string;
  fee: Keypair; // deposit / fee address
  vault: PublicKey;
  id: Uint8Array;
};

function makeSession(phrase: string): Session {
  const key = new QlockKey(phrase);
  const { pda, id } = vaultFromKey(key);
  return { key, phrase: normalizeMnemonic(phrase), fee: Keypair.fromSeed(key.depositSeed), vault: pda, id };
}

type Toast = { kind: "ok" | "err" | "info"; text: string; tx?: string } | null;

export function useSession() {
  const [s, setS] = useState<Session | null>(() => {
    try {
      const p = sessionStorage.getItem(SS);
      return p ? makeSession(p) : null;
    } catch {
      return null;
    }
  });
  const login = (phrase: string) => {
    const x = makeSession(phrase);
    try {
      sessionStorage.setItem(SS, x.phrase);
    } catch {
      /* private mode */
    }
    setS(x);
    return x;
  };
  const logout = () => {
    try {
      sessionStorage.removeItem(SS);
    } catch {
      /* ignore */
    }
    setS(null);
  };
  return { session: s, login, logout };
}

export function SafePanel({ session, login, logout }: ReturnType<typeof useSession>) {
  const [modal, setModal] = useState<"create" | "login" | null>(null);
  const [digits, setDigits] = useState<number[] | null>(null);
  const [toast, setToast] = useState<Toast>(null);

  if (!session) {
    return (
      <Shell digits={null}>
        <div className="empty">
          <p className="lead">Your quantum-resistant Safe Wallet, made in your browser.</p>
          <button className="btn primary wide" onClick={() => setModal("create")}>
            Create my Safe Wallet
          </button>
          <button className="btn ghost wide" onClick={() => setModal("login")}>
            Log in with my 24 words
          </button>
          <p className="fine">No wallet to connect. Your 24 words are the key.</p>
        </div>
        {modal === "create" && (
          <CreateModal
            onClose={() => setModal(null)}
            onCreate={(p) => {
              login(p);
              setModal(null);
            }}
          />
        )}
        {modal === "login" && (
          <LoginModal
            onClose={() => setModal(null)}
            onLogin={(p) => {
              login(p);
              setModal(null);
            }}
          />
        )}
      </Shell>
    );
  }
  return (
    <Shell digits={digits} vault={session.vault.toBase58()}>
      <Wallet s={session} setDigits={setDigits} setToast={setToast} logout={logout} />
      {toast && <ToastView t={toast} onClose={() => setToast(null)} />}
    </Shell>
  );
}

function Wallet({
  s,
  setDigits,
  setToast,
  logout,
}: {
  s: Session;
  setDigits: (d: number[] | null) => void;
  setToast: (t: Toast) => void;
  logout: () => void;
}) {
  const [dep, setDep] = useState<Holding[]>([]);
  const [sealed, setSealed] = useState<Holding[]>([]);
  const [exists, setExists] = useState<boolean | null>(null);
  const [tab, setTab] = useState<"deposit" | "send">("deposit");
  const [busy, setBusy] = useState("");
  const child = useRef(1);
  const payer = s.fee.publicKey;
  const signTx = useCallback(async (tx: Transaction) => (tx.partialSign(s.fee), tx), [s.fee]);

  const refresh = useCallback(async () => {
    try {
      const [d, v, info] = await Promise.all([holdingsOf(conn, payer, false), holdingsOf(conn, s.vault, true), readVault(conn, s.vault)]);
      setDep(d);
      setSealed(info ? v : []);
      setExists(!!info);
    } catch {
      /* transient */
    }
  }, [payer, s.vault]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [refresh]);

  const fail = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e);
    const insufficient = /insufficient|0x1\b|debit an account/i.test(m);
    setToast({
      kind: "err",
      text: insufficient ? "Not enough SOL at your deposit address for network fees. Add about 0.01 SOL." : m.length > 160 ? m.slice(0, 160) + "…" : m,
    });
  };

  const solAtDeposit = dep.find((h) => h.mint === NATIVE)?.amount ?? 0n;
  const arriving = dep.filter((h) => (h.mint === NATIVE ? h.amount > FEE_RESERVE : h.amount > 0n));
  const sealedNonZero = sealed.filter((h) => h.amount > 0n);

  // ---------- seal everything that arrived ----------
  const sealAll = async () => {
    setToast(null);
    try {
      if (solAtDeposit < 3_000_000n) throw new Error("Send at least 0.01 SOL to your deposit address first. It pays network fees.");
      let last = "";
      if (!exists) {
        setBusy("Creating your vault…");
        const { ixs } = createVaultIx(s.key, payer);
        last = await sendAndConfirm(conn, ixs, payer, signTx);
        setExists(true);
      }
      // tokens first, SOL last (so fees are paid before the SOL sweep)
      const fresh = await holdingsOf(conn, payer, false);
      const toks = fresh.filter((h) => h.mint !== NATIVE && h.amount > 0n);
      for (const h of toks) {
        setBusy(`Sealing ${metaOf(h.mint).symbol}…`);
        last = await sendAndConfirm(conn, lockIxs(payer, s.vault, h, h.amount), payer, signTx);
      }
      const sol = (await conn.getBalance(payer, "confirmed")) - Number(FEE_RESERVE);
      if (sol > 1_000_000) {
        setBusy("Sealing SOL…");
        last = await sendAndConfirm(conn, lockIxs(payer, s.vault, { mint: NATIVE, amount: BigInt(sol), decimals: 9 }, BigInt(sol)), payer, signTx);
      }
      setToast({ kind: "ok", text: "Sealed. Your assets are in the quantum-resistant vault.", tx: last || undefined });
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };

  // ---------- send out of the vault ----------
  const send = async (h: Holding, amount: bigint, to: PublicKey) => {
    setToast(null);
    try {
      if (solAtDeposit < 1_000_000n) throw new Error("Keep about 0.01 SOL at your deposit address to pay network fees.");
      setBusy("Finding your current key…");
      const v = await readVault(conn, s.vault);
      if (!v) throw new Error("Vault not found.");
      const c = await findPosition(s.key, v.root, child.current);
      setBusy("Signing with your one-time key…");
      const plan = await buildUnlock({ key: s.key, id: s.id, vault: s.vault, currentRoot: v.root, child: c, payer, dest: to, h, amount });
      setDigits(digestToDigits(plan.digest));
      if (plan.setup.length && h.mint !== NATIVE) {
        const prog = new PublicKey(h.tokenProgram!);
        const dst = getAssociatedTokenAddressSync(new PublicKey(h.mint), to, true, prog);
        if (!(await conn.getAccountInfo(dst))) {
          setBusy("Opening the token account at the destination…");
          await sendAndConfirm(conn, plan.setup, payer, signTx);
        }
      }
      setBusy("Sending…");
      const sig = await sendAndConfirm(conn, plan.unlock, payer, signTx);
      child.current = plan.nextChild;
      setToast({ kind: "ok", text: `Sent ${fmtAmount(amount, h.decimals)} ${metaOf(h.mint).symbol}. Vault re-sealed with a fresh key.`, tx: sig });
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
      setTimeout(() => setDigits(null), 2200);
    }
  };

  return (
    <>
      <SealedList list={sealedNonZero} exists={exists} />
      {arriving.length > 0 && (
        <div className="arrive">
          <div className="lbl">Arrived at your deposit address</div>
          <ArrivingList list={arriving} />
          <button className="btn primary wide" disabled={!!busy} onClick={sealAll}>
            {busy && tab === "deposit" ? (
              <>
                <span className="spin" /> {busy}
              </>
            ) : (
              "Seal into vault"
            )}
          </button>
        </div>
      )}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "deposit"} className={tab === "deposit" ? "on" : ""} onClick={() => setTab("deposit")}>
          Deposit
        </button>
        <button role="tab" aria-selected={tab === "send"} className={tab === "send" ? "on" : ""} onClick={() => setTab("send")}>
          Send
        </button>
      </div>
      {tab === "deposit" ? (
        <Deposit addr={payer.toBase58()} sol={solAtDeposit} />
      ) : (
        <SendForm list={sealedNonZero} busy={busy} onSubmit={send} />
      )}
      <div className="panel-foot">
        <KeyBackup phrase={s.phrase} vault={s.vault.toBase58()} />
        <button className="link" onClick={logout}>
          Log out
        </button>
      </div>
    </>
  );
}

function Deposit({ addr, sol }: { addr: string; sol: bigint }) {
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    QRCode.toDataURL(addr, { margin: 1, width: 240, color: { dark: "#E9EDF3", light: "#07090C" } }).then(setQr);
  }, [addr]);
  return (
    <div className="deposit">
      <div className="dep-row">
        {qr && <img className="qr" src={qr} alt="Deposit address QR code" width={112} height={112} />}
        <div className="dep-info">
          <div className="lbl">Your deposit address</div>
          <div className="dep-addr mono">{addr}</div>
          <button
            className="btn sm"
            onClick={() => {
              navigator.clipboard?.writeText(addr);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? "Copied" : "Copy address"}
          </button>
        </div>
      </div>
      <ol className="dep-steps">
        <li>
          Send SOL or any Solana token here, from an exchange or any wallet.
          {sol < FEE_RESERVE && <b> Include about 0.01 SOL for network fees.</b>}
        </li>
        <li>Tap “Seal into vault”. Only your 24 words can open it again.</li>
      </ol>
    </div>
  );
}

function SendForm({ list, busy, onSubmit }: { list: Holding[]; busy: string; onSubmit: (h: Holding, a: bigint, to: PublicKey) => void }) {
  const [mint, setMint] = useState("");
  const [amt, setAmt] = useState("");
  const [to, setTo] = useState("");
  useEffect(() => {
    if (!list.find((h) => h.mint === mint)) setMint(list[0]?.mint ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.map((h) => h.mint).join(",")]);
  const h = list.find((x) => x.mint === mint);
  const parsed = h ? parseAmount(amt, h.decimals) : null;
  const tooMuch = !!h && parsed !== null && parsed > h.amount;
  let dest: PublicKey | null = null;
  try {
    dest = to.trim() ? new PublicKey(to.trim()) : null;
  } catch {
    dest = null;
  }
  const ok = !!h && parsed !== null && parsed > 0n && !tooMuch && !!dest && !busy;
  const sym = h ? metaOf(h.mint).symbol : "";
  if (list.length === 0) return <div className="hempty pad">Seal something first, then you can send it anywhere from here.</div>;
  return (
    <form
      className="move"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onSubmit(h!, parsed!, dest!);
      }}
    >
      <label className="lbl">From your vault</label>
      <AssetPicker list={list} value={mint} onChange={(m) => (setMint(m), setAmt(""))} />
      <div className={"amount" + (tooMuch ? " bad" : "")}>
        <input inputMode="decimal" placeholder="0.00" value={amt} onChange={(e) => setAmt(e.target.value.replace(",", "."))} aria-label="Amount" />
        <span className="sym">{sym}</span>
        <button type="button" className="max" disabled={!h} onClick={() => h && setAmt(fmtAmount(h.amount, h.decimals, h.decimals).replace(/,/g, ""))}>
          Max
        </button>
      </div>
      <label className="lbl" htmlFor="to">
        To
      </label>
      <input
        id="to"
        className={"addr-in mono" + (to && !dest ? " bad" : "")}
        placeholder="Any Solana address"
        value={to}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setTo(e.target.value)}
      />
      <button className="btn primary wide" disabled={!ok}>
        {busy ? (
          <>
            <span className="spin" /> {busy}
          </>
        ) : (
          `Send ${amt || ""} ${sym}`.replace(/\s+/g, " ").trim()
        )}
      </button>
      <p className="fine center">Signed once with a one-time key, then your vault re-seals with a fresh one.</p>
    </form>
  );
}

function SealedList({ list, exists }: { list: Holding[]; exists: boolean | null }) {
  const meta = useMeta(list.map((h) => h.mint));
  return (
    <div className="holdings top">
      <div className="lbl">Sealed in your vault</div>
      {list.length === 0 ? (
        <div className="hempty">{exists === false ? "Your vault opens with your first deposit." : "Nothing sealed yet."}</div>
      ) : (
        list.map((h) => (
          <div className="hrow" key={h.mint}>
            <TokenRow h={h} m={meta(h.mint)} />
          </div>
        ))
      )}
    </div>
  );
}

function ArrivingList({ list }: { list: Holding[] }) {
  const meta = useMeta(list.map((h) => h.mint));
  return (
    <>
      {list.map((h) => (
        <div className="hrow" key={h.mint}>
          <TokenRow h={h.mint === NATIVE ? { ...h, amount: h.amount - FEE_RESERVE } : h} m={meta(h.mint)} />
        </div>
      ))}
    </>
  );
}

function Shell({ children, digits, vault }: { children: React.ReactNode; digits: number[] | null; vault?: string }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <div className="ph-row">
          <span className={"state" + (digits ? " signing" : vault ? " sealed" : "")}>
            <i />
            {digits ? "Signing" : vault ? "Sealed" : "Locked out"}
          </span>
          {vault && (
            <a className="addr" href={explorer("address", vault)} target="_blank" rel="noreferrer" title="Vault on Solscan">
              Vault {short(vault, 4)}
            </a>
          )}
          {CLUSTER !== "mainnet" && <span className="net">{CLUSTER}</span>}
        </div>
        <Chains digits={digits} compact height={92} />
        <div className="ph-cap">{digits ? "One-time signature: 24 chains revealed at their depths" : "24 hash chains · 256 steps each"}</div>
      </div>
      <div className="panel-body">{children}</div>
    </div>
  );
}

function AssetPicker({ list, value, onChange }: { list: Holding[]; value: string; onChange: (m: string) => void }) {
  const meta = useMeta(list.map((h) => h.mint));
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, []);
  const cur = list.find((h) => h.mint === value);
  return (
    <div className="picker" ref={ref}>
      <button type="button" className="pick" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        {cur ? <TokenRow h={cur} m={meta(cur.mint)} /> : <span className="muted">Choose an asset</span>}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <div className="menu" role="listbox">
          {list.map((h) => (
            <button
              type="button"
              role="option"
              aria-selected={h.mint === value}
              key={h.mint}
              className="menu-item"
              onClick={() => {
                onChange(h.mint);
                setOpen(false);
              }}
            >
              <TokenRow h={h} m={meta(h.mint)} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TokenRow({ h, m }: { h: Holding; m: { symbol: string; name: string; icon?: string } }) {
  return (
    <span className="trow">
      <span className="ticon">{m.icon ? <img src={m.icon} alt="" /> : <b>{m.symbol.slice(0, 1)}</b>}</span>
      <span className="tname">
        <b>{m.symbol}</b>
        <small>{m.name}</small>
      </span>
      <span className="tbal mono">{fmtAmount(h.amount, h.decimals, 4)}</span>
    </span>
  );
}

function extractWords(t: string) {
  const words = t.toLowerCase().match(/[a-z]+/g) ?? [];
  for (let i = 0; i + 24 <= words.length; i++) {
    const cand = words.slice(i, i + 24).join(" ");
    if (isValidMnemonic(cand)) return cand;
  }
  return t.trim();
}

function keyFile(phrase: string, vault: string) {
  const words = phrase.split(" ");
  return [
    "QLOCK SAFE WALLET KEY",
    "",
    "These 24 words are your login and the only way to open your Qlock vault.",
    "Keep them offline. Anyone with them can open your vault.",
    "",
    words.map((w, i) => `${String(i + 1).padStart(2, " ")}. ${w}`).join("\n"),
    "",
    `Vault: ${vault}`,
    `Network: Solana ${CLUSTER}`,
    "",
  ].join("\n");
}

function downloadKey(phrase: string, vault: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([keyFile(phrase, vault)], { type: "text/plain" }));
  a.download = `qlock-key-${vault.slice(0, 6)}.txt`;
  a.click();
}

function KeyBackup({ phrase, vault }: { phrase: string; vault: string }) {
  return (
    <button className="link" onClick={() => downloadKey(phrase, vault)}>
      Download key file again
    </button>
  );
}

function CreateModal({ onClose, onCreate }: { onClose: () => void; onCreate: (p: string) => void }) {
  const phrase = useMemo(() => newMnemonic(), []);
  const words = phrase.split(" ");
  const [saved, setSaved] = useState(false);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const vault = useMemo(() => vaultFromKey(new QlockKey(phrase)).pda.toBase58(), [phrase]);
  return (
    <Modal onClose={onClose} title="Your 24 words">
      <p className="mtext">
        This is your Safe Wallet. The words are made in this tab and never leave it. You log in with them. <b>Lose them and the vault stays locked forever.</b>
      </p>
      <div className={"words" + (shown ? "" : " blur")} onClick={() => setShown(true)}>
        {words.map((w, i) => (
          <span key={i}>
            <i>{i + 1}</i>
            {w}
          </span>
        ))}
        {!shown && <button className="reveal">Click to reveal</button>}
      </div>
      <div className="row2">
        <button
          className="btn"
          onClick={() => {
            downloadKey(phrase, vault);
            setShown(true);
          }}
        >
          Download key file
        </button>
        <button
          className="btn"
          onClick={() => {
            navigator.clipboard?.writeText(phrase);
            setShown(true);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy words"}
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I saved my 24 words somewhere safe.</span>
      </label>
      <button className="btn primary wide" disabled={!saved} onClick={() => onCreate(phrase)}>
        Open my Safe Wallet
      </button>
    </Modal>
  );
}

function LoginModal({ onClose, onLogin }: { onClose: () => void; onLogin: (p: string) => void }) {
  const [p, setP] = useState("");
  const valid = isValidMnemonic(p);
  return (
    <Modal onClose={onClose} title="Log in">
      <p className="mtext">Paste your 24 words or load your key file. They stay in this tab.</p>
      <textarea
        className="ta"
        rows={4}
        spellCheck={false}
        autoComplete="off"
        value={p}
        onChange={(e) => setP(e.target.value)}
        onDrop={async (e) => {
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f) setP(extractWords(await f.text()));
        }}
        placeholder="word1 word2 word3 …"
      />
      <div className="keyin-row">
        <label className="filebtn">
          Load key file
          <input type="file" accept=".txt,text/plain" hidden onChange={async (e) => e.target.files?.[0] && setP(extractWords(await e.target.files[0].text()))} />
        </label>
        {p && !valid && <span className="fine bad">That is not a valid 24-word key.</span>}
      </div>
      <button className="btn primary wide" disabled={!valid} onClick={() => onLogin(p)}>
        Log in
      </button>
    </Modal>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="mhead">
          <h3>{title}</h3>
          <button className="x" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ToastView({ t, onClose }: { t: NonNullable<Toast>; onClose: () => void }) {
  useEffect(() => {
    if (t.kind === "ok") {
      const x = setTimeout(onClose, 9000);
      return () => clearTimeout(x);
    }
  }, [t, onClose]);
  return (
    <div className={"toast " + t.kind} role="status">
      <span>{t.text}</span>
      {t.tx && (
        <a href={explorer("tx", t.tx)} target="_blank" rel="noreferrer">
          View
        </a>
      )}
      <button className="x" onClick={onClose} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

export { toHex };
