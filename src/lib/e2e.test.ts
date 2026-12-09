import { describe, it, expect } from "vitest";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { QlockKey, newMnemonic } from "./wots";
import { createVaultIx, readVault, findPosition, holdingsOf, lockIxs, buildUnlock, sendAndConfirm, NATIVE } from "./vault";

const RPC = process.env.E2E_RPC;
const d = RPC ? describe : describe.skip;

d("qlock e2e (live WinterWallet program)", () => {
  const conn = new Connection(RPC!, "confirmed");
  const user = Keypair.generate();
  const sign = async (tx: Transaction) => (tx.partialSign(user), tx);
  const key = new QlockKey(newMnemonic());
  let vault: PublicKey;
  let id: Uint8Array;

  it("funds the user", async () => {
    const s = await conn.requestAirdrop(user.publicKey, 5 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(s, "confirmed");
    expect(await conn.getBalance(user.publicKey)).toBeGreaterThan(0);
  }, 60_000);

  it("creates a vault", async () => {
    const r = createVaultIx(key, user.publicKey);
    vault = r.pda;
    id = r.id;
    await sendAndConfirm(conn, r.ixs, user.publicKey, sign);
    const v = await readVault(conn, vault);
    expect(v).not.toBeNull();
    expect(await findPosition(key, v!.root)).toBe(1);
  }, 60_000);

  for (const prog of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    it(`locks and unlocks SOL + a token (${prog.toBase58().slice(0, 6)})`, async () => {
      const mint = await createMint(conn, user, user.publicKey, null, 6, undefined, undefined, prog);
      const ata = await getOrCreateAssociatedTokenAccount(conn, user, mint, user.publicKey, false, undefined, undefined, prog);
      await mintTo(conn, user, mint, ata.address, user, 1_000_000_000n, [], undefined, prog);

      const mine = await holdingsOf(conn, user.publicKey, false);
      const tok = mine.find((h) => h.mint === mint.toBase58())!;
      const sol = mine.find((h) => h.mint === NATIVE)!;
      await sendAndConfirm(conn, [...lockIxs(user.publicKey, vault, tok, 400_000_000n), ...lockIxs(user.publicKey, vault, sol, 1_000_000_000n)], user.publicKey, sign);

      let vh = await holdingsOf(conn, vault, true);
      const vt = vh.find((h) => h.mint === mint.toBase58())!;
      expect(vt.amount).toBe(400_000_000n);

      // unlock part of the token
      let v = (await readVault(conn, vault))!;
      let child = await findPosition(key, v.root);
      const p1 = await buildUnlock({ key, id, vault, currentRoot: v.root, child, payer: user.publicKey, dest: user.publicKey, h: vt, amount: 150_000_000n });
      if (p1.setup.length) await sendAndConfirm(conn, p1.setup, user.publicKey, sign);
      await sendAndConfirm(conn, p1.unlock, user.publicKey, sign);
      vh = await holdingsOf(conn, vault, true);
      expect(vh.find((h) => h.mint === mint.toBase58())!.amount).toBe(250_000_000n);

      // replaying the same signed unlock must fail (key rotated)
      await expect(sendAndConfirm(conn, p1.unlock, user.publicKey, sign)).rejects.toThrow();

      // unlock SOL
      v = (await readVault(conn, vault))!;
      child = await findPosition(key, v.root, p1.nextChild);
      expect(child).toBe(p1.nextChild);
      const vs = vh.find((h) => h.mint === NATIVE)!;
      const p2 = await buildUnlock({ key, id, vault, currentRoot: v.root, child, payer: user.publicKey, dest: user.publicKey, h: vs, amount: vs.amount });
      await sendAndConfirm(conn, p2.unlock, user.publicKey, sign);
      vh = await holdingsOf(conn, vault, true);
      expect(vh.find((h) => h.mint === NATIVE)!.amount).toBe(0n);

      // a wrong key cannot open it
      const wrong = new QlockKey(newMnemonic());
      await expect(findPosition(wrong, (await readVault(conn, vault))!.root, 1, 20)).rejects.toThrow();
    }, 120_000);
  }
});
