import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  createInitializeInstruction,
  findWinterWalletPda,
  deserializeWinterWalletAccount,
  AdvancePlan,
  createWithdrawPlan,
  createSetComputeUnitLimitInstruction,
  createSetComputeUnitPriceInstruction,
  estimateLegacyTransactionSize,
  WALLET_ACCOUNT_LEN,
} from "../sdk";
import { QlockKey, INIT_TAG, digestParts, recoverRoot, toHex } from "./wots";

export const NATIVE = "SOL";

export type Holding = {
  mint: string; // "SOL" for native
  amount: bigint; // raw units
  decimals: number;
  tokenProgram?: string;
  account?: string;
};

export function vaultFromKey(key: QlockKey): { id: Uint8Array; pda: PublicKey } {
  const sig = key.sign(0, [INIT_TAG]);
  const id = recoverRoot(sig, digestParts([INIT_TAG]));
  const [pda] = findWinterWalletPda(id);
  return { id, pda };
}

/** Instruction that creates the vault on-chain (signature at position 0, next root = position 1). */
export function createVaultIx(key: QlockKey, payer: PublicKey): { ixs: TransactionInstruction[]; pda: PublicKey; id: Uint8Array } {
  const sig = key.sign(0, [INIT_TAG]);
  const id = recoverRoot(sig, digestParts([INIT_TAG]));
  const [pda] = findWinterWalletPda(id);
  const ix = createInitializeInstruction(payer, pda, sig, key.root(1));
  return { ixs: [createSetComputeUnitLimitInstruction(1_400_000), ix], pda, id };
}

export async function readVault(conn: Connection, pda: PublicKey) {
  const info = await conn.getAccountInfo(pda, "confirmed");
  if (!info || info.data.length !== WALLET_ACCOUNT_LEN) return null;
  return { ...deserializeWinterWalletAccount(new Uint8Array(info.data)), lamports: info.lamports };
}

/** Find the signing position whose root matches the on-chain root. */
export async function findPosition(key: QlockKey, onchainRoot: Uint8Array, hint = 1, max = 5000): Promise<number> {
  const target = toHex(onchainRoot);
  const tryAt = (c: number) => toHex(key.root(c)) === target;
  if (hint >= 1 && tryAt(hint)) return hint;
  for (let c = 1; c <= max; c++) {
    if (c === hint) continue;
    if (tryAt(c)) return c;
    if (c % 25 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error("This key phrase does not open this vault.");
}

export async function rentForVault(conn: Connection) {
  return conn.getMinimumBalanceForRentExemption(WALLET_ACCOUNT_LEN);
}

export async function holdingsOf(conn: Connection, owner: PublicKey, isVault: boolean): Promise<Holding[]> {
  const [lamports, t1, t2, rent] = await Promise.all([
    conn.getBalance(owner, "confirmed"),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed"),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM_ID }, "confirmed"),
    isVault ? rentForVault(conn) : Promise.resolve(0),
  ]);
  const out: Holding[] = [];
  const sol = BigInt(Math.max(0, lamports - rent));
  out.push({ mint: NATIVE, amount: sol, decimals: 9 });
  for (const [list, prog] of [
    [t1, TOKEN_PROGRAM_ID],
    [t2, TOKEN_2022_PROGRAM_ID],
  ] as const) {
    for (const a of list.value) {
      const info = (a.account.data as any).parsed?.info;
      if (!info) continue;
      const amt = BigInt(info.tokenAmount.amount);
      if (amt === 0n) continue;
      out.push({
        mint: info.mint,
        amount: amt,
        decimals: info.tokenAmount.decimals,
        tokenProgram: prog.toBase58(),
        account: a.pubkey.toBase58(),
      });
    }
  }
  return out;
}

/** Instructions that move `amount` of an asset from the user into the vault. */
export function lockIxs(user: PublicKey, vault: PublicKey, h: Holding, amount: bigint): TransactionInstruction[] {
  if (h.mint === NATIVE) {
    return [SystemProgram.transfer({ fromPubkey: user, toPubkey: vault, lamports: amount })];
  }
  const mint = new PublicKey(h.mint);
  const prog = new PublicKey(h.tokenProgram!);
  const src = h.account ? new PublicKey(h.account) : getAssociatedTokenAddressSync(mint, user, false, prog);
  const dst = getAssociatedTokenAddressSync(mint, vault, true, prog);
  return [
    createAssociatedTokenAccountIdempotentInstruction(user, dst, vault, mint, prog),
    createTransferCheckedInstruction(src, mint, dst, user, amount, h.decimals, [], prog),
  ];
}

export type UnlockPlan = {
  /** Optional setup tx (creates the destination token account), signed by the user wallet only. */
  setup: TransactionInstruction[];
  /** The Winternitz-signed vault instruction. */
  unlock: TransactionInstruction[];
  digest: Uint8Array;
  nextChild: number;
};

const CU = 1_400_000;

/**
 * Build the unlock: one Advance signed at `child` that moves `amount` of `h`
 * out of the vault to `dest`, and rotates the vault to the key at child + 1.
 */
export async function buildUnlock(opts: {
  key: QlockKey;
  id: Uint8Array;
  vault: PublicKey;
  currentRoot: Uint8Array;
  child: number;
  payer: PublicKey;
  dest: PublicKey;
  h: Holding;
  amount: bigint;
  priorityMicroLamports?: bigint;
}): Promise<UnlockPlan> {
  const { key, id, vault, currentRoot, child, payer, dest, h, amount } = opts;
  if (toHex(key.root(child)) !== toHex(currentRoot)) throw new Error("Key position out of sync.");
  const newRoot = key.root(child + 1);
  let plan;
  const setup: TransactionInstruction[] = [];
  if (h.mint === NATIVE) {
    plan = createWithdrawPlan({ walletPda: vault, receiver: dest, lamports: amount, newRoot });
  } else {
    const mint = new PublicKey(h.mint);
    const prog = new PublicKey(h.tokenProgram!);
    const src = getAssociatedTokenAddressSync(mint, vault, true, prog);
    const dst = getAssociatedTokenAddressSync(mint, dest, true, prog);
    setup.push(createAssociatedTokenAccountIdempotentInstruction(payer, dst, dest, mint, prog));
    plan = new AdvancePlan({
      walletPda: vault,
      newRoot,
      innerInstructions: [createTransferCheckedInstruction(src, mint, dst, vault, amount, h.decimals, [], prog)],
    });
  }
  const digest = await plan.digest(id, currentRoot);
  const sig = key.signPrehashed(child, digest);
  const ixs = [createSetComputeUnitLimitInstruction(CU)];
  if (opts.priorityMicroLamports && opts.priorityMicroLamports > 0n)
    ixs.push(createSetComputeUnitPriceInstruction(opts.priorityMicroLamports));
  ixs.push(plan.createInstruction(sig));
  if (estimateLegacyTransactionSize(payer, ixs) > 1232) {
    // drop the price instruction first, then the limit, to fit the 1232-byte cap
    ixs.splice(1, ixs.length - 2);
    if (estimateLegacyTransactionSize(payer, ixs) > 1232) throw new Error("Transaction too large.");
  }
  return { setup, unlock: ixs, digest, nextChild: child + 1 };
}

export async function sendAndConfirm(
  conn: Connection,
  ixs: TransactionInstruction[],
  payer: PublicKey,
  signTx: (tx: Transaction) => Promise<Transaction>,
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(...ixs);
  const signed = await signTx(tx);
  const raw = signed.serialize();
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 0 });
  // poll (no websocket) and rebroadcast until confirmed or the blockhash expires
  for (let i = 0; ; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error("Transaction failed on-chain.");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    if (i % 2 === 1) {
      const h = await conn.getBlockHeight("confirmed").catch(() => 0);
      if (h > lastValidBlockHeight) throw new Error("Transaction expired. Nothing was moved, try again.");
      conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    }
  }
}

export function fmtAmount(raw: bigint, decimals: number, max = 6): string {
  const neg = raw < 0n;
  const v = neg ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = (v % base).toString().padStart(decimals, "0").slice(0, Math.min(max, decimals));
  frac = frac.replace(/0+$/, "");
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + w + (frac ? "." + frac : "");
}

export function parseAmount(s: string, decimals: number): bigint | null {
  const t = s.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > decimals) return null;
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export const SOL_DECIMALS = 9;
export { LAMPORTS_PER_SOL };
