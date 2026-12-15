import { useEffect, useRef, useState } from 'react'
import { useApp } from '../app/AppContext'
import { txUrl } from '../lib/config'
import { askDrip, DRIP_MIN_STRK, dripAsked, needsDrip, SEPOLIA_FAUCET } from '../lib/drip'
import { errorText } from '../lib/units'
import { ExternalLink } from './kit'

const DRIP_STRK = 5n * 10n ** 17n // 0.5 STRK, the worker's top-up level

type State = { s: 'idle' } | { s: 'asking' } | { s: 'sent'; tx?: string } | { s: 'failed'; why: string }

const POLL_MS = 8_000
const POLL_FOR_MS = 180_000

/**
 * Testnet: a connected wallet with no STRK and no test USDC gets both from the K1 test worker without a
 * click, so its first wallet prompt is the plan approval. Hidden once the wallet holds either.
 */
/** `onMint` opens the wallet mint (the fallback when the drip cannot help). */
export function TestnetDrip({ onMint }: { onMint?: () => void }) {
  const { address, balances, readOnly, wrongChain, tokenNote, refresh, showTestToken } = useApp()
  const shown = useRef(false)
  const [st, setSt] = useState<State>({ s: 'idle' })
  const empty = !readOnly && !wrongChain && tokenNote === 'mock' && !!address && needsDrip(balances)

  useEffect(() => {
    if (!empty || !address || st.s !== 'idle') return
    if (dripAsked(address)) {
      setSt({ s: 'failed', why: '' })
      return
    }
    setSt({ s: 'asking' })
    askDrip(address).then(
      (r) => setSt(r.status === 'sent' ? { s: 'sent', tx: r.txHash } : r.status === 'already' ? { s: 'sent', tx: r.txHash } : { s: 'idle' }),
      (e) => setSt({ s: 'failed', why: errorText(e) }),
    )
  }, [empty, address, st.s])

  // Funds landed: ask the wallet to list the test token once (wallets only know tokens on their lists).
  useEffect(() => {
    if (st.s !== 'sent' || empty || shown.current || !showTestToken) return
    shown.current = true
    void showTestToken('in').catch(() => undefined)
  }, [st.s, empty, showTestToken])

  // Funds are on their way: re-read balances until they land.
  useEffect(() => {
    if (st.s !== 'sent' || !empty) return
    const started = Date.now()
    const t = setInterval(() => {
      if (Date.now() - started > POLL_FOR_MS) clearInterval(t)
      else void refresh()
    }, POLL_MS)
    return () => clearInterval(t)
  }, [st.s, empty, refresh])

  if (!empty || !balances) return null
  // The worker tops STRK up to 0.5 only when the wallet has less than that.
  const lowStrk = balances.strk < DRIP_STRK
  if (st.s === 'asking' || st.s === 'sent') {
    return (
      <div className="notice-queued" role="status">
        {lowStrk
          ? 'Sending you test funds: 1,000 test USDC to try a plan and 0.5 STRK for network fees. This takes about 30 seconds.'
          : 'Sending you 1,000 test USDC to try a plan. This takes about 30 seconds.'}
        {st.s === 'sent' && st.tx && <> <ExternalLink href={txUrl(st.tx)}>Transaction</ExternalLink></>}
      </div>
    )
  }
  if (st.s === 'failed') {
    return (
      <div className="notice-info">
        {balances.strk < DRIP_MIN_STRK
          ? <>This wallet needs test STRK for network fees. Get some from the <ExternalLink href={SEPOLIA_FAUCET}>Starknet Sepolia faucet</ExternalLink>, then get test USDC here.</>
          : <>This wallet has no test USDC yet.</>}
        {onMint && <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" onClick={onMint}>Get 1,000 test USDC</button></div>}
        {st.why && <div className="faint" style={{ marginTop: 4 }}>Automatic test funds: {st.why}</div>}
      </div>
    )
  }
  return null
}
