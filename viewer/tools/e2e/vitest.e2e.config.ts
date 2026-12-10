// Live Sepolia + Garden testnet harness (not part of `npm test`): `npx vitest run --config tools/e2e/vitest.e2e.config.ts`.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: { __BUILD_COMMIT__: JSON.stringify('e2e'), __BUILD_TIME__: JSON.stringify('') },
  test: { include: ['tools/e2e/*.e2e.ts'], environment: 'node', testTimeout: 600_000, root: new URL('../..', import.meta.url).pathname },
})
