/**
 * Starknet wallet (Ready / Argent X, Braavos, …). Discovery follows get-starknet v4's rule for
 * injected wallets (`scanObjectForWallets` + `isFullWallet`: every `window.starknet*` object with
 * id, name, version, icon, request, on, off), written out here rather than imported: the
 * get-starknet-core bundle also carries a module-federation loader (remote "virtual wallet" code,
 * direct `eval`) and un-namespaced localStorage writes, which this page's CSP and storage rules
 * forbid (§6.1, §7).
 *
 * The page asks the wallet for exactly three things: accounts, the chain id, and `execute(calls)`.
 * It NEVER calls signMessage / signTypedData (T21; src/lib/rules.test.ts enforces this).
 */
import { RpcProvider, WalletAccount, type Call } from 'starknet'
import { CONSTANTS, RPC_URLS } from './config'

/** The injected wallet object (get-starknet's `StarknetWindowObject`, the parts this page uses). */
export interface StarknetWindowObject {
  id: string
  name: string
  version: string
  icon: string | { light?: string; dark?: string }
  request: (call: { type: string; params?: unknown }) => Promise<unknown>
  on: (...a: unknown[]) => void
  off: (...a: unknown[]) => void
}

// get-starknet also requires version, icon, on and off; some mobile in-app browsers inject a leaner
// object (or add those later), so only what this page needs to talk to the wallet is required here.
const WALLET_KEYS = ['id', 'name', 'request'] as const
const isFullWallet = (x: unknown): x is StarknetWindowObject =>
  x !== null && typeof x === 'object' && WALLET_KEYS.every((k) => k in (x as object)) && typeof (x as { request?: unknown }).request === 'function'

export interface DetectedWallet {
  id: string
  name: string
  icon?: string
  wallet: StarknetWindowObject
}

/** Names wallets are known to inject under (read directly too: some in-app browsers define them as non-own or late). */
const KNOWN_KEYS = ['starknet_braavos', 'starknet_argentX', 'starknet_ready', 'starknet'] as const

const windowKeys = (): string[] => {
  const own = Object.getOwnPropertyNames(window).filter((k) => k.startsWith('starknet'))
  return [...new Set([...own, ...KNOWN_KEYS])]
}

export function detectWallets(): DetectedWallet[] {
  const out: DetectedWallet[] = []
  for (const key of windowKeys()) {
    let w: unknown
    try {
      w = (window as unknown as Record<string, unknown>)[key]
    } catch {
      continue
    }
    if (!isFullWallet(w) || out.some((o) => o.wallet === w || o.id === w.id)) continue
    const icon = typeof w.icon === 'string' ? w.icon : w.icon && typeof w.icon === 'object' ? w.icon.light : undefined
    // Only inline data: icons are rendered (CSP img-src 'self' data:; no remote images).
    out.push({ id: w.id, name: w.name, icon: icon?.startsWith('data:image/') ? icon : undefined, wallet: w })
  }
  return out
}

/** Inside the Braavos app's own browser (StarknetKit's test: "braavos" in the user agent). */
export const isBraavosApp = (): boolean => typeof navigator !== 'undefined' && /braavos/i.test(navigator.userAgent)

const BRAAVOS_PAGE = 'braavos.html'
/** The Braavos variant of this page (same app; its CSP lets Braavos inject its wallet). */
export const braavosPageUrl = (): string => new URL(BRAAVOS_PAGE, location.href).href.split('#')[0]

/**
 * The Braavos app browser goes to braavos.html; every other browser stays on (or returns to) the
 * strict index.html. The hash route is kept. Returns true when a redirect was started.
 */
export function routeBraavosPage(): boolean {
  const onBraavosPage = location.pathname.endsWith('/' + BRAAVOS_PAGE)
  if (isBraavosApp() === onBraavosPage) return false
  const target = new URL(onBraavosPage ? './' : BRAAVOS_PAGE, location.href)
  target.hash = location.hash
  location.replace(target.href)
  return true
}

// ---- diagnostics for in-app browsers where no wallet shows up (text only, nothing sent anywhere)
const cspLog: string[] = []
/** Records Content-Security-Policy blocks, e.g. a wallet that injects itself with an inline script. Call once at startup. */
export function startCspLog(): void {
  document.addEventListener('securitypolicyviolation', (e) => {
    if (cspLog.length < 10) cspLog.push(`${e.effectiveDirective} blocked ${e.blockedURI || '(inline)'}${e.sourceFile ? ` from ${e.sourceFile}` : ''}`)
  })
}

export function walletDiagnostics(): string[] {
  const lines = [`user agent: ${navigator.userAgent}`, `Braavos app browser: ${isBraavosApp() ? 'yes' : 'no'}`]
  for (const key of windowKeys()) {
    let w: unknown
    try {
      w = (window as unknown as Record<string, unknown>)[key]
    } catch (e) {
      lines.push(`${key}: throws (${String(e).slice(0, 60)})`)
      continue
    }
    if (w === undefined) continue
    const keys = w && typeof w === 'object' ? Object.keys(w).slice(0, 15).join(', ') : ''
    lines.push(`${key}: ${typeof w}${keys ? ` {${keys}}` : ''}${isFullWallet(w) ? ' · usable' : ' · not usable (needs id, name, request())'}`)
  }
  if (lines.length === 2) lines.push('no window.starknet* object found')
  lines.push(cspLog.length ? `CSP blocks: ${cspLog.join(' | ')}` : 'CSP blocks: none recorded')
  return lines
}

let provider: RpcProvider | undefined
export const writeProvider = (): RpcProvider => (provider ??= new RpcProvider({ nodeUrl: RPC_URLS[0] }))

export async function connectWallet(w: DetectedWallet, silent = false): Promise<WalletAccount> {
  return silent ? WalletAccount.connectSilent(writeProvider(), w.wallet as never) : WalletAccount.connect(writeProvider(), w.wallet as never)
}

/** The chain the WALLET is on (not our RPC), as a shortstring hex, e.g. 0x534e5f5345504f4c4941. */
export async function walletChainId(w: DetectedWallet): Promise<string> {
  const id = await w.wallet.request({ type: 'wallet_requestChainId' })
  return '0x' + BigInt(id as string).toString(16)
}

export const isAppChain = (chainIdHex: string): boolean => BigInt(chainIdHex) === BigInt(CONSTANTS.chainIdHex)

export async function switchToAppChain(w: DetectedWallet): Promise<void> {
  await w.wallet.request({ type: 'wallet_switchStarknetChain', params: { chainId: CONSTANTS.chainIdHex } })
}

/** One wallet-approved multicall. Returns the tx hash; the outcome is read from OUR RPCs, not the wallet. */
export async function sendCalls(account: WalletAccount, calls: Call[]): Promise<string> {
  const { transaction_hash } = await account.execute(calls)
  return transaction_hash
}

export function chainNameOf(chainIdHex: string): string {
  try {
    const s = new TextDecoder().decode(Uint8Array.from(BigInt(chainIdHex).toString(16).match(/../g)!.map((h) => parseInt(h, 16))))
    return s === 'SN_MAIN' ? 'Starknet mainnet' : s === 'SN_SEPOLIA' ? 'Starknet Sepolia' : s
  } catch {
    return chainIdHex
  }
}

/** Wallets reject with various shapes; this recognises "the user said no". */
export function isUserRejection(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : typeof e === 'object' && e !== null ? JSON.stringify(e) : String(e)).toLowerCase()
  return /reject|denied|cancel|user abort|declined|refused|not allowed/.test(m)
}

/**
 * A phone or tablet, from the device itself (UA client hints, user agent, iPadOS touch), not from the
 * window width: a narrow desktop window is not a phone, and a phone has no wallet extension to install.
 */
export function isPhone(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  if (nav.userAgentData?.mobile) return true
  if (/Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i.test(nav.userAgent)) return true
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1 // iPadOS reports a desktop UA
}

/**
 * Opens a page inside the Braavos app's browser: `https://link.braavos.app/dapp/<full URL>`, the
 * format StarknetKit's Braavos Mobile connector uses (it passes `window.origin`; this page lives under
 * a path on GitHub Pages, so the full page URL is passed). Not tied to a network: the wallet's own
 * network setting applies, and the page warns when it differs.
 */
export const braavosDappLink = (pageUrl: string): string => `https://link.braavos.app/dapp/${pageUrl}`

export interface WatchedToken {
  address: string
  symbol: string
  decimals: number
  name: string
}

/** Testnet tokens are on no wallet's list: ask the wallet to show one (`wallet_watchAsset`; not a signature). */
export async function watchToken(w: DetectedWallet, t: WatchedToken): Promise<boolean> {
  const r = await w.wallet.request({ type: 'wallet_watchAsset', params: { type: 'ERC20', options: t } } as never)
  return r === true
}
