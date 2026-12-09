import { Connection } from "@solana/web3.js";
const params = new URLSearchParams(window.location.search);
const c = params.get("cluster") || import.meta.env.VITE_CLUSTER;
export const CLUSTER: "mainnet" | "devnet" | "local" =
  c === "devnet" ? "devnet" : c === "local" && import.meta.env.DEV ? "local" : "mainnet";

export const RPC =
  CLUSTER === "local"
    ? "http://127.0.0.1:8999"
    : CLUSTER === "devnet"
    ? import.meta.env.VITE_DEVNET_RPC || "https://api.devnet.solana.com"
    : import.meta.env.VITE_RPC || window.location.origin + "/api/rpc";

export const conn = new Connection(RPC, { commitment: "confirmed", wsEndpoint: "wss://unused.invalid" });

export const BRAND = {
  name: "Qlock",
  ticker: "$QLOCK",
  // Token contract address: paste it here at launch. Empty = the token row is hidden.
  ca: "49FqBM451aV2oAozpcyyUSJguTbZLey21suzZgp3pump",
  x: "",
  github: "https://github.com/nomotiondev/qlock",
  program: "winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa",
};

export const explorer = (kind: "tx" | "address", v: string) =>
  `https://solscan.io/${kind === "tx" ? "tx" : "account"}/${v}${CLUSTER === "devnet" ? "?cluster=devnet" : CLUSTER === "local" ? "?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8999" : ""}`;
