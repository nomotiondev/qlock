// Solana JSON-RPC relay for the Qlock web app.
// Keeps the RPC provider URL server-side (SOLANA_RPC_URL), forwards only the
// methods the app needs, and only for requests coming from the app itself.
const ALLOWED = new Set([
  "getAccountInfo", "getBalance", "getParsedTokenAccountsByOwner", "getTokenAccountsByOwner",
  "getLatestBlockhash", "sendTransaction", "getSignatureStatuses", "getBlockHeight",
  "getMinimumBalanceForRentExemption", "simulateTransaction", "getMultipleAccounts",
  "getFeeForMessage", "getSlot", "getRecentPrioritizationFees", "getGenesisHash", "getEpochInfo", "getVersion",
]);
const UPSTREAM = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || "https://qlockvault.xyz,https://www.qlockvault.xyz,https://qlock-app.vercel.app")
    .split(",").map((s) => s.trim()).filter(Boolean)
);

// Best-effort per-instance limiter: 120 JSON-RPC calls per IP per minute.
const WINDOW_MS = 60_000;
const MAX_CALLS = 120;
const hits = new Map();
function limited(ip, n) {
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now - h.t > WINDOW_MS) h = { t: now, n: 0 };
  h.n += n;
  hits.set(ip, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > WINDOW_MS) hits.delete(k);
  return h.n > MAX_CALLS;
}

const deny = (res, code, id, message) =>
  res.status(code).json({ jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } });

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const origin = req.headers.origin || "";
  if (!ORIGINS.has(origin)) return deny(res, 403, null, "origin not allowed");
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { return res.status(400).end(); } }
  const calls = Array.isArray(body) ? body : [body];
  if (calls.length > 20 || calls.some((c) => !c || !ALLOWED.has(c.method)))
    return deny(res, 403, calls[0]?.id, "method not allowed");
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  if (limited(ip, calls.length)) return deny(res, 429, calls[0]?.id, "rate limited");
  try {
    const r = await fetch(UPSTREAM, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    res.status(r.status).setHeader("content-type", "application/json").setHeader("cache-control", "no-store").send(text);
  } catch {
    res.status(502).json({ jsonrpc: "2.0", id: calls[0]?.id ?? null, error: { code: -32000, message: "upstream unavailable" } });
  }
}
