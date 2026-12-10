/// <reference types="vitest/config" />
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { assertNoMainnetOverride, isChainId, resolveChainConstants, CHAINS } from 'starknet-worker-protocol/constants'

/**
 * Hosting rules (ARCHITECTURE.md §6.1): relative base so the same build runs from any origin,
 * hash router (src/main.tsx), and chain constants from starknet-worker-protocol. A `VITE_*SN_MAIN*`
 * override makes the build FAIL (N4); overrides for Sepolia are honoured (see .env).
 */
/**
 * `inlineScripts` is set for braavos.html only: the Braavos Android app browser injects its wallet
 * with an inline <script>, which `script-src 'self'` blocks (diagnosed 2026-12-10: "script-src-elem
 * blocked inline", no window.starknet_braavos). Every other directive is the same on both pages.
 */
function csp(connect: string[], inlineScripts = false): string {
  return [
    "default-src 'self'",
    inlineScripts ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${connect.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

function cspPlugin(connect: string[]): Plugin {
  return {
    name: 'dca-csp',
    apply: 'build', // the dev server injects inline scripts for HMR; the CSP is checked on `vite build` / `vite preview`
    transformIndexHtml: (html, ctx) =>
      html.replace('<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${csp(connect, /braavos\.html$/.test(ctx.filename))}" />`),
  }
}

function gitCommit(): string {
  try {
    return execSync('git rev-parse --short=12 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return process.env.GITHUB_SHA?.slice(0, 12) ?? 'uncommitted'
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  assertNoMainnetOverride(env) // N4: throws -> the build fails
  const chain = env.VITE_CHAIN || 'SN_SEPOLIA'
  if (!isChainId(chain)) throw new Error(`VITE_CHAIN must be SN_MAIN or SN_SEPOLIA, got ${chain}`)
  const c = resolveChainConstants(chain, env)
  // connect-src (ARCHITECTURE.md §7): relays (wss:, custom workers may use their own), the bundled
  // RPC hosts of both chains, Garden (Phase 5) and mempool.space (opt-in code path, Phase 5).
  const rpcOrigins = new Set<string>([...c.rpcUrls, ...Object.values(CHAINS).flatMap((x) => [...x.rpcUrls])].map((u) => new URL(u).origin))
  const connect = ['wss:', ...rpcOrigins, 'https://api.garden.finance', 'https://testnet.api.garden.finance', 'https://mempool.space']
  return {
    base: './',
    plugins: [react(), cspPlugin(connect)],
    define: {
      __BUILD_COMMIT__: JSON.stringify(gitCommit()),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
    build: {
      sourcemap: true,
      target: 'es2022',
      // braavos.html: the same app with inline scripts allowed, for the Braavos app browser only (see csp()).
      rollupOptions: { input: { main: fileURLToPath(new URL('index.html', import.meta.url)), braavos: fileURLToPath(new URL('braavos.html', import.meta.url)) } },
    },
    test: { environment: 'node', setupFiles: ['./src/test/setup.ts'] },
  }
})
