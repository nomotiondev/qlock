// Winternitz one-time signatures, byte-for-byte compatible with
// blueshift-gg/winterwallet `winterwallet-core` (N = 22, SHA-256 chains,
// hardened HMAC-SHA512 derivation from a BIP-39 seed).
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { hmac } from "@noble/hashes/hmac";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

export const N = 22;
export const TOTAL = N + 2;
export const SIG_LEN = TOTAL * 32;

const enc = new TextEncoder();

export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256); // 24 words
}

export function normalizeMnemonic(m: string): string {
  return m.trim().toLowerCase().split(/\s+/).join(" ");
}

export function isValidMnemonic(m: string): boolean {
  return validateMnemonic(normalizeMnemonic(m), wordlist);
}

export function mnemonicSeed(m: string): Uint8Array {
  return pbkdf2(sha512, enc.encode(normalizeMnemonic(m)), enc.encode("mnemonic"), {
    c: 2048,
    dkLen: 64,
  });
}

type Node = { key: Uint8Array; chain: Uint8Array };

function master(seed: Uint8Array): Node {
  const i = hmac(sha512, enc.encode("Winternitz seed"), seed);
  return { key: i.slice(0, 32), chain: i.slice(32) };
}

function child(n: Node, index: number): Node {
  const data = new Uint8Array(1 + 32 + 4);
  data[0] = 0;
  data.set(n.key, 1);
  new DataView(data.buffer).setUint32(33, (index | 0x80000000) >>> 0, false);
  const i = hmac(sha512, n.chain, data);
  return { key: i.slice(0, 32), chain: i.slice(32) };
}

function chainHash(seed: Uint8Array, iters: number): Uint8Array {
  let cur = seed;
  for (let k = 0; k < iters; k++) cur = sha256(cur);
  return cur;
}

/** A derived key-position context: master node computed once per mnemonic. */
export class QlockKey {
  private readonly m: Node;
  /** 32-byte Ed25519 seed for the deposit / fee address (separate HMAC branch, one-way from the words). */
  readonly depositSeed: Uint8Array;
  constructor(mnemonic: string) {
    if (!isValidMnemonic(mnemonic)) throw new Error("Invalid key phrase");
    const seed = mnemonicSeed(mnemonic);
    this.m = master(seed);
    this.depositSeed = hmac(sha512, enc.encode("Qlock deposit v1"), seed).slice(0, 32);
  }

  /** Private scalars at (wallet 0, parent 0, child). */
  private privkey(childIdx: number): Uint8Array[] {
    let n = this.m;
    for (const idx of [0, 0, childIdx]) n = child(n, idx);
    const out: Uint8Array[] = [];
    for (let i = 0; i < TOTAL; i++) out.push(child(n, i).key);
    return out;
  }

  root(childIdx: number): Uint8Array {
    const sk = this.privkey(childIdx);
    return merklize(sk.map((s) => chainHash(s, 255)));
  }

  /** Sign the preimage parts (concatenated, SHA-256, first N bytes). */
  sign(childIdx: number, parts: Uint8Array[]): Uint8Array {
    return this.signPrehashed(childIdx, digestParts(parts));
  }

  /** Sign a full 32-byte SHA-256 digest (only the first N bytes are used). */
  signPrehashed(childIdx: number, digest: Uint8Array): Uint8Array {
    const sk = this.privkey(childIdx);
    const sig = new Uint8Array(SIG_LEN);
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const b = digest[i];
      sig.set(chainHash(sk[i], b), i * 32);
      sum += 255 - b;
    }
    sig.set(chainHash(sk[N], (sum >> 8) & 0xff), N * 32);
    sig.set(chainHash(sk[N + 1], sum & 0xff), (N + 1) * 32);
    return sig;
  }
}

export function digestParts(parts: Uint8Array[]): Uint8Array {
  const h = sha256.create();
  for (const p of parts) h.update(p);
  return h.digest();
}

/** Recover the public key from a signature and return its merkle root. */
export function recoverRoot(sig: Uint8Array, digest: Uint8Array): Uint8Array {
  const pk: Uint8Array[] = [];
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const b = digest[i];
    pk.push(chainHash(sig.slice(i * 32, i * 32 + 32), 255 - b));
    sum += 255 - b;
  }
  pk.push(chainHash(sig.slice(N * 32, N * 32 + 32), 255 - ((sum >> 8) & 0xff)));
  pk.push(chainHash(sig.slice((N + 1) * 32, (N + 2) * 32), 255 - (sum & 0xff)));
  return merklize(pk);
}

function cat(...xs: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(xs.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const x of xs) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

const LEAF = new Uint8Array([0]);
const NODE = new Uint8Array([1]);

export function merklize(leaves: Uint8Array[]): Uint8Array {
  const stack: Uint8Array[] = [];
  const levels: number[] = [];
  for (const leaf of leaves) {
    let h = sha256(cat(LEAF, leaf));
    let level = 0;
    while (stack.length > 0 && levels[levels.length - 1] === level) {
      const top = stack.pop()!;
      levels.pop();
      h = sha256(cat(NODE, top, h));
      level++;
    }
    stack.push(h);
    levels.push(level);
  }
  while (stack.length > 1) {
    let top = stack.pop()!;
    let topLevel = levels.pop()!;
    const nextLevel = levels[levels.length - 1];
    while (topLevel < nextLevel) {
      top = sha256(cat(NODE, top, top));
      topLevel++;
    }
    const next = stack.pop()!;
    levels.pop();
    stack.push(sha256(cat(NODE, next, top)));
    levels.push(topLevel + 1);
  }
  return stack[0];
}

export const INIT_TAG = enc.encode("WINTERWALLET_INITIALIZE");

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
