<p align="center"><img src="public/logo.svg" width="72" alt="Qlock"></p>

<h1 align="center">Qlock</h1>

<p align="center">A quantum-resistant Safe Wallet for Solana.<br><a href="https://qlockvault.xyz">qlockvault.xyz</a></p>

Qlock seals SOL and SPL tokens in a vault that only a one-time, hash-based
Winternitz signature can open. There is no wallet to connect: a 24-word phrase
generated in your browser is the only key.

## How it works

1. **Create your Safe Wallet.** The browser generates 24 words (BIP-39). Nothing leaves the page.
2. **Deposit and seal.** The words also derive a regular deposit address, so any wallet or exchange can send to it. Tap *Seal* and the assets move into your vault.
3. **Send anytime.** Each send is signed once with a Winternitz key, then the vault re-seals under the next key derived from the same words.

The vault is a PDA of [WinterWallet](https://github.com/blueshift-gg/winterwallet),
Blueshift's open-source Winternitz program, deployed on Solana mainnet at
`winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa`.

| | |
|---|---|
| Signature | Winternitz OTS, 22 message chains + 2 checksum chains, SHA-256, 768 bytes |
| Public key | Merkle root of the 24 chain ends |
| Key derivation | BIP-39 seed, hardened HMAC-SHA512 (`Winternitz seed`), path wallet 0 / parent 0 / child *n* |
| Deposit address | Ed25519 key from HMAC-SHA512(`Qlock deposit v1`, seed), one-way from the words |

## Code

```
src/lib/wots.ts       Winternitz keys, signing, root recovery (byte-for-byte with winterwallet-core)
src/lib/vault.ts      vault creation, seal, unlock transactions
src/components/       Safe Wallet UI and the hash-chain visual
src/sdk/              vendored WinterWallet TypeScript SDK (MIT, see LICENSE-winterwallet)
api/rpc.js            Vercel function relaying JSON-RPC to the provider in SOLANA_RPC_URL
```

## Run it

```bash
npm install
npm run dev        # http://localhost:5191
npm test           # WOTS test vectors from winterwallet-core
```

End-to-end tests run against a local validator with the mainnet program cloned:

```bash
solana-test-validator --rpc-port 8999 --url mainnet-beta \
  --clone-upgradeable-program winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa
E2E_RPC=http://127.0.0.1:8999 npx vitest run src/lib/e2e.test.ts
```

Open the app against it with `?cluster=local` in dev, or `?cluster=devnet` for devnet.

### Deploy

Set `SOLANA_RPC_URL` (your RPC provider URL) and optionally `ALLOWED_ORIGINS`
(comma-separated) in your Vercel project.

## Security

- Your 24 words never leave the browser. Lose them and the vault stays locked: nobody can recover it.
- WinterWallet has not had a formal audit and its maintainers hold the program's upgrade key. Start with amounts you are comfortable with.
- Report issues by opening a GitHub issue. Never post your words.

## License

MIT. The vendored SDK in `src/sdk` is MIT-licensed by Blueshift.
