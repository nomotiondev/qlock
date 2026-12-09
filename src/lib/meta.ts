import { useEffect, useState } from "react";
import { CLUSTER } from "../config";

export type Meta = { symbol: string; name: string; icon?: string };

const cache = new Map<string, Meta>();
cache.set("SOL", { symbol: "SOL", name: "Solana", icon: "/sol.svg" });

async function load(mints: string[]) {
  const need = mints.filter((m) => !cache.has(m));
  if (!need.length || CLUSTER === "devnet") return;
  for (let i = 0; i < need.length; i += 50) {
    const chunk = need.slice(i, i + 50);
    try {
      const r = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${chunk.join(",")}`);
      const list = (await r.json()) as { id: string; symbol: string; name: string; icon?: string }[];
      for (const t of list) cache.set(t.id, { symbol: t.symbol, name: t.name, icon: t.icon });
    } catch {
      /* metadata is cosmetic */
    }
  }
}

export function short(a: string, n = 4) {
  return a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a;
}

export function metaOf(mint: string): Meta {
  return cache.get(mint) ?? { symbol: short(mint), name: "Token" };
}

export function useMeta(mints: string[]) {
  const [, setV] = useState(0);
  const key = mints.join(",");
  useEffect(() => {
    let live = true;
    load(mints).then(() => live && setV((x) => x + 1));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return metaOf;
}
