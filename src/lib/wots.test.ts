import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QlockKey, mnemonicSeed, toHex, INIT_TAG, recoverRoot, digestParts } from "./wots";

const v = Object.fromEntries(
  readFileSync(fileURLToPath(new URL("./fixtures/winterwallet-vectors.txt", import.meta.url)), "utf8").trim().split("\n").map((l) => { const i = l.indexOf(" "); return [l.slice(0, i), l.slice(i + 1)]; })
);
const M = "earn foster affair make exclude object spring oppose one hollow garage kind";
const enc = new TextEncoder();

describe("wots vs winterwallet-core", () => {
  const k = new QlockKey(M);
  it("seed", () => expect(toHex(mnemonicSeed(M))).toBe(v.seed));
  it("roots", () => {
    expect(toHex(k.root(0))).toBe(v.root0);
    expect(toHex(k.root(1))).toBe(v.root1);
    expect(toHex(k.root(2))).toBe(v.root2);
  });
  it("signature", () => {
    const parts = [enc.encode("hello"), enc.encode(" world")];
    const sig = k.sign(1, parts);
    expect(toHex(sig)).toBe(v.sig1);
    expect(toHex(recoverRoot(sig, digestParts(parts)))).toBe(v.root1);
  });
  it("init id", () => {
    const sig = k.sign(0, [INIT_TAG]);
    expect(toHex(recoverRoot(sig, digestParts([INIT_TAG])))).toBe(v.initid);
  });
});
