/// <reference types="vitest/config" />
import { execSync } from 'node:child_process'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { assertNoMainnetOverride, isChainId, resolveChainConstants, CHAINS } from 'starknet-worker-protocol/constants'

/**
 * Hosting rules (ARCHITECTURE.md §6.1): relative base so the same build runs from any origin,
 * hash router (src/main.tsx), and chain constants from starknet-worker-protocol. A `VITE_*SN_MAIN*`
 * override makes the build FAIL (N4); overrides for Sepolia are honoured (see .env).
 */
function csp(connect: string[]): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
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
    transformIndexHtml: (html) =>
      html.replace('<!--CSP-->', `<meta http-equiv="Content-Security-Policy" content="${csp(connect)}" />`),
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
    build: { sourcemap: true, target: 'es2022' },
    test: { environment: 'node', setupFiles: ['./src/test/setup.ts'] },
  }
})
