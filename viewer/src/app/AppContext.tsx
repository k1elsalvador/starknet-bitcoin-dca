import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Call, WalletAccount } from 'starknet'
import { CONSTANTS, IS_MAINNET, REGISTRY, SWEEP } from '../lib/config'
import { Chain, readBalances, readOwner, readQuote, readRegistryInfo, waitForReceipt, type Balances, type OwnerState, type RegistryInfo } from '../lib/chain'
import { loadSettings, loadWalletPrefs, saveSettings, saveWalletPrefs, storageAvailable, type Settings } from '../lib/storage'
import { errorText, fullHex, sameAddress } from '../lib/units'
import { isLive, slotAt } from '../lib/model'
import { chainNameOf, connectWallet, detectWallets, isAppChain, isUserRejection, sendCalls, switchToAppChain, walletChainId, watchToken, type DetectedWallet } from '../lib/wallet'
import { askInfo, classifyError, subscribeStatus, workerList, type AskState, type InfoResult, type SelectedStatus, type WorkerRef } from '../lib/worker'
import { TEST_TOKEN_META } from '../lib/drip'

export type WalletState = 'none' | 'idle' | 'choosing' | 'connecting' | 'rejected' | 'connected'

export type TxState =
  | { phase: 'idle' }
  | { phase: 'waiting'; title: string }
  | { phase: 'rejected'; title: string }
  | { phase: 'submitted'; title: string; hash: string }
  | { phase: 'accepted'; title: string; hash: string }
  | { phase: 'reverted'; title: string; hash: string; reason: string }
  | { phase: 'not_visible'; title: string; hash: string }
  | { phase: 'error'; title: string; message: string }

export interface WorkerView {
  ref: WorkerRef
  status?: SelectedStatus
  info?: InfoResult
  ask: AskState
}

/** `match` = registry tokens equal the protocol constants; `mock` = testnet mock tokens; `mismatch` = refuse (mainnet). */
export type TokenNote = 'match' | 'mock' | 'mismatch'

interface AppValue {
  settings: Settings
  updateSettings: (s: Settings) => void
  storageOk: boolean | undefined
  chain: Chain
  registry: string | null
  info?: RegistryInfo
  infoError?: string
  tokenNote?: TokenNote

  wallets: DetectedWallet[]
  walletState: WalletState
  walletError?: string
  account?: WalletAccount
  address?: string
  walletName?: string
  walletChain?: string
  wrongChain: boolean
  connect: (w?: DetectedWallet) => Promise<void>
  cancelChoose: () => void
  disconnect: () => void
  switchChain: () => Promise<void>

  owner?: string
  readOnly: boolean
  setViewOnly: (addr: string | undefined) => void

  balances?: Balances
  balancesError?: string
  /** BTC/USD from the registry's own oracle (`quote_min_out`), for "≈ $" lines only. */
  btcUsd?: { price: bigint; decimals: number; at: number }
  ownerState?: OwnerState
  ownerError?: string
  ownerLoading: boolean
  ownerAt?: number
  refresh: () => Promise<void>
  /** Testnet: asks the connected wallet to list a test token (`in` = mUSDC, `out` = mstrkBTC). */
  showTestToken?: (which: 'in' | 'out') => Promise<boolean>

  tx: TxState
  /** `onSubmitted` runs as soon as the wallet returns a hash (before the receipt), so callers can record it. */
  send: (calls: Call[], title: string, onSubmitted?: (hash: string) => void | Promise<void>) => Promise<boolean>
  clearTx: () => void
  canSign: boolean

  workers: WorkerView[]
  askWorker: (npub: string) => void
}

const Ctx = createContext<AppValue | null>(null)

export function useApp(): AppValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp outside AppProvider')
  return v
}

export function AppProvider({ children }: { children: ReactNode }) {
  const chain = useMemo(() => new Chain(), [])
  const [settings, setSettings] = useState<Settings>(() => loadSettings())
  const [storageOk, setStorageOk] = useState<boolean>()
  const [info, setInfo] = useState<RegistryInfo>()
  const [infoError, setInfoError] = useState<string>()

  const [wallets, setWallets] = useState<DetectedWallet[]>([])
  const [walletState, setWalletState] = useState<WalletState>('none')
  const [walletError, setWalletError] = useState<string>()
  const [account, setAccount] = useState<WalletAccount>()
  const [address, setAddress] = useState<string>()
  const [activeWallet, setActiveWallet] = useState<DetectedWallet>()
  const [walletChain, setWalletChain] = useState<string>()
  const [viewOnly, setViewOnlyState] = useState<string | undefined>(() => loadWalletPrefs().viewOnlyOwner)

  const [balances, setBalances] = useState<Balances>()
  const [balancesError, setBalancesError] = useState<string>()
  const [ownerState, setOwnerState] = useState<OwnerState>()
  const [ownerError, setOwnerError] = useState<string>()
  const [ownerLoading, setOwnerLoading] = useState(false)
  const [ownerAt, setOwnerAt] = useState<number>()
  const [tx, setTx] = useState<TxState>({ phase: 'idle' })
  const [workers, setWorkers] = useState<WorkerView[]>([])
  const [btcUsd, setBtcUsd] = useState<{ price: bigint; decimals: number; at: number }>()

  const owner = address ?? viewOnly
  const readOnly = !address
  const wrongChain = !!walletChain && !isAppChain(walletChain)

  useEffect(() => {
    void storageAvailable().then(setStorageOk)
  }, [])

  // ---- registry (pinned) and its immutable tokens
  useEffect(() => {
    if (!REGISTRY) return
    let cancelled = false
    readRegistryInfo(chain, REGISTRY)
      .then((i) => !cancelled && (setInfo(i), setInfoError(undefined)))
      .catch((e) => !cancelled && setInfoError(errorText(e)))
    return () => {
      cancelled = true
    }
  }, [chain])

  const tokenNote: TokenNote | undefined = info
    ? sameAddress(info.tokenIn, CONSTANTS.tokens.usdc.address) && sameAddress(info.tokenOut, CONSTANTS.tokens.strkbtc.address)
      ? 'match'
      : IS_MAINNET
        ? 'mismatch'
        : 'mock'
    : undefined

  // ---- BTC/USD for display: the registry's oracle read (reverts when stale; then no "≈ $" is shown)
  useEffect(() => {
    if (!REGISTRY || !info) return
    let cancelled = false
    const read = () => readQuote(chain, REGISTRY!, 1_000_000n, 0)
      .then((q) => !cancelled && setBtcUsd({ price: q.btcPrice, decimals: q.btcDecimals, at: Date.now() }))
      .catch(() => !cancelled && setBtcUsd(undefined))
    void read()
    const t = setInterval(read, 120_000)
    return () => { cancelled = true; clearInterval(t) }
  }, [chain, info])

  // ---- wallet discovery (wallets inject asynchronously; look again shortly after load)
  useEffect(() => {
    const look = () => {
      const w = detectWallets()
      setWallets((prev) => (prev.length === w.length && prev.every((p, i) => p.wallet === w[i].wallet) ? prev : w))
      setWalletState((s) => (s === 'none' && w.length ? 'idle' : s))
    }
    look()
    // Extensions inject at different times; mobile in-app browsers can take several seconds.
    const timers = [300, 800, 1500, 3000, 6000, 10_000].map((ms) => setTimeout(look, ms))
    const onVisible = () => document.visibilityState === 'visible' && look()
    document.addEventListener('visibilitychange', onVisible)
    return () => (timers.forEach(clearTimeout), document.removeEventListener('visibilitychange', onVisible))
  }, [])

  const attach = useCallback(async (w: DetectedWallet, acc: WalletAccount) => {
    setAccount(acc)
    setAddress(acc.address)
    setActiveWallet(w)
    setWalletState('connected')
    setWalletError(undefined)
    saveWalletPrefs({ ...loadWalletPrefs(), lastAddress: acc.address, walletId: w.id })
    try {
      setWalletChain(await walletChainId(w))
    } catch {
      setWalletChain(undefined)
    }
    acc.onAccountChange((a) => {
      const next = Array.isArray(a) ? a[0] : (a as unknown as string | undefined)
      if (next) setAddress(next)
    })
    acc.onNetworkChanged((c) => {
      if (c) setWalletChain('0x' + BigInt(c as string).toString(16))
    })
  }, [])

  // silent reconnect to the last wallet (no prompt)
  const triedSilent = useRef(false)
  useEffect(() => {
    if (triedSilent.current || wallets.length === 0) return
    triedSilent.current = true
    const id = loadWalletPrefs().walletId
    const w = wallets.find((x) => x.id === id)
    if (!w) return
    connectWallet(w, true)
      .then((acc) => (acc.address ? attach(w, acc) : undefined))
      .catch(() => undefined)
  }, [wallets, attach])

  const connect = useCallback(async (w?: DetectedWallet) => {
    const found = wallets.length ? wallets : detectWallets()
    if (found.length === 0) {
      setWalletState('none')
      return
    }
    const target = w ?? (found.length === 1 ? found[0] : undefined)
    if (!target) {
      setWalletState('choosing')
      return
    }
    setWalletState('connecting')
    setWalletError(undefined)
    try {
      await attach(target, await connectWallet(target))
    } catch (e) {
      setWalletState('rejected')
      setWalletError(isUserRejection(e) ? 'Connection cancelled in the wallet.' : errorText(e))
    }
  }, [wallets, attach])

  const disconnect = useCallback(() => {
    setAccount(undefined)
    setAddress(undefined)
    setActiveWallet(undefined)
    setWalletChain(undefined)
    setBalances(undefined)
    setOwnerState(undefined)
    setWalletState(wallets.length ? 'idle' : 'none')
    saveWalletPrefs({ viewOnlyOwner: viewOnly })
  }, [wallets.length, viewOnly])

  const switchChain = useCallback(async () => {
    if (!activeWallet) return
    try {
      await switchToAppChain(activeWallet)
      setWalletChain(await walletChainId(activeWallet))
    } catch (e) {
      setWalletError(isUserRejection(e) ? 'Network switch cancelled in the wallet.' : errorText(e))
    }
  }, [activeWallet])

  const setViewOnly = useCallback((a: string | undefined) => {
    setViewOnlyState(a)
    setOwnerState(undefined)
    setBalances(undefined)
    saveWalletPrefs({ ...loadWalletPrefs(), viewOnlyOwner: a })
  }, [])

  // ---- chain reads for the owner
  const refresh = useCallback(async () => {
    if (!REGISTRY || !owner) return
    setOwnerLoading(true)
    const tasks: Promise<unknown>[] = []
    if (info) {
      tasks.push(
        readBalances(chain, info, REGISTRY, owner, SWEEP.token, SWEEP.htlc)
          .then((b) => (setBalances(b), setBalancesError(undefined)))
          .catch((e) => setBalancesError(errorText(e))),
      )
    }
    tasks.push(
      readOwner(chain, REGISTRY, owner)
        .then((s) => (setOwnerState(s), setOwnerError(undefined), setOwnerAt(Date.now())))
        .catch((e) => setOwnerError(errorText(e))),
    )
    await Promise.all(tasks)
    setOwnerLoading(false)
  }, [chain, info, owner])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Re-read every 60 s; every 10 s while a buy is due, so it shows within seconds of landing; and
  // right after the next slot opens. Also on returning to the tab.
  useEffect(() => {
    const now = Math.floor(Date.now() / 1000)
    const live = (ownerState?.views ?? []).filter((v) => isLive(v) && !v.plan.paused)
    const due = live.some((v) => slotAt(v.plan, now).open)
    const next = Math.min(...live.map((v) => slotAt(v.plan, now)).filter((x) => !x.open).map((x) => x.slot))
    const timers = [setInterval(() => void refresh(), due ? 10_000 : 60_000)]
    const t2 = Number.isFinite(next) && next - now < 3600 ? setTimeout(() => void refresh(), (next - now + 5) * 1000) : undefined
    const onVis = () => document.visibilityState === 'visible' && void refresh()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      timers.forEach(clearInterval)
      if (t2) clearTimeout(t2)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [refresh, ownerState])

  // ---- transactions (outcome read from OUR RPCs, not from the wallet's return value)
  const canSign = !!account && !wrongChain && !!REGISTRY && !!info && tokenNote !== 'mismatch'

  const send = useCallback(async (calls: Call[], title: string, onSubmitted?: (hash: string) => void | Promise<void>): Promise<boolean> => {
    if (!account) {
      await connect()
      return false
    }
    if (!canSign) return false
    setTx({ phase: 'waiting', title })
    let hash: string
    try {
      hash = await sendCalls(account, calls)
    } catch (e) {
      setTx(isUserRejection(e) ? { phase: 'rejected', title } : { phase: 'error', title, message: errorText(e) })
      return false
    }
    setTx({ phase: 'submitted', title, hash })
    try {
      await onSubmitted?.(hash)
    } catch {
      /* bookkeeping only; the transaction is already on its way */
    }
    const r = await waitForReceipt(chain, hash)
    if (!r) {
      setTx({ phase: 'not_visible', title, hash })
      return false
    }
    if (r.execution_status !== 'SUCCEEDED') {
      setTx({ phase: 'reverted', title, hash, reason: r.revert_reason ?? 'no reason given' })
      return false
    }
    setTx({ phase: 'accepted', title, hash })
    await refresh()
    setTimeout(() => void refresh(), 8000) // event indexers can lag a block behind receipts
    return true
  }, [account, canSign, chain, connect, refresh])

  const clearTx = useCallback(() => setTx({ phase: 'idle' }), [])

  // ---- workers: status (kind 39930, pinned pubkey) + one `info` round trip each
  const workerRefs = useMemo(() => workerList(settings), [settings])
  const askWorker = useCallback((npub: string) => {
    const w = workerRefs.find((x) => x.npub === npub)
    if (!w) return
    setWorkers((ws) => ws.map((x) => (x.ref.npub === npub ? { ...x, ask: { kind: 'asking', since: Date.now() } } : x)))
    askInfo(w)
      .then((info) => setWorkers((ws) => ws.map((x) => (x.ref.npub === npub ? { ...x, info, ask: { kind: 'answered', at: Date.now() } } : x))))
      .catch((e) => setWorkers((ws) => ws.map((x) => (x.ref.npub === npub ? { ...x, ask: classifyError(e) } : x))))
  }, [workerRefs])

  useEffect(() => {
    setWorkers(workerRefs.map((ref) => ({ ref, ask: { kind: 'idle' } })))
    const subs = workerRefs.map((ref) => {
      try {
        return subscribeStatus(ref, (status) => setWorkers((ws) => ws.map((x) => (x.ref.npub === ref.npub && (!x.status || status.createdAt >= x.status.createdAt) ? { ...x, status } : x))))
      } catch {
        return { close() {} }
      }
    })
    for (const ref of workerRefs) askWorker(ref.npub)
    return () => subs.forEach((s) => s.close())
  }, [workerRefs, askWorker])

  const updateSettings = useCallback((s: Settings) => {
    saveSettings(s)
    setSettings(loadSettings())
  }, [])

  const showTestToken = useMemo(() => {
    if (!activeWallet || !info || tokenNote !== 'mock' || IS_MAINNET) return undefined
    return (which: 'in' | 'out') => watchToken(activeWallet, { address: fullHex(which === 'in' ? info.tokenIn : info.tokenOut), ...TEST_TOKEN_META[which] })
  }, [activeWallet, info, tokenNote])

  const value: AppValue = {
    settings, updateSettings, storageOk, chain, registry: REGISTRY, info, infoError, tokenNote,
    wallets, walletState, walletError, account, address, walletName: activeWallet?.name, walletChain, wrongChain,
    connect, cancelChoose: () => setWalletState(wallets.length ? 'idle' : 'none'), disconnect, switchChain,
    owner, readOnly, setViewOnly,
    balances, balancesError, btcUsd, ownerState, ownerError, ownerLoading, ownerAt, refresh,
    showTestToken,
    tx, send, clearTx, canSign,
    workers, askWorker,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const walletChainName = (c?: string): string => (c ? chainNameOf(c) : 'unknown network')
