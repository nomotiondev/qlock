import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ["buffer"], globals: { Buffer: true } })],
  server: {
    port: 5191,
    proxy: {
      "/api/rpc": { target: "https://api.mainnet-beta.solana.com", changeOrigin: true, rewrite: () => "/" },
    },
  },
  test: { environment: "node" },
} as any);
