/**
 * Bitcoin destination keys and addresses, derived in the browser (ARCHITECTURE.md §6.2 destination
 * rules, H7). Watch-only: account-level extended PUBLIC keys and addresses only; this module never
 * sees a private key or seed.
 *
 * Script type is always explicit (the user picks it): many wallets export BIP84 accounts as
 * `xpub`/`tpub`, so the prefix alone cannot be trusted to say p2wpkh vs p2pkh. Supported: p2wpkh
 * (BIP84, `m/84'/coin'/account'`) and p2tr (BIP86, `m/86'/coin'/account'`), the two script types
 * Garden pays to.
 */
import { HDKey } from '@scure/bip32'
import { bech32, bech32m, createBase58check } from '@scure/base'
import { sha256 } from '@noble/hashes/sha2.js'
import { ripemd160 } from '@noble/hashes/legacy.js'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js'
import { bytesToHex } from '@noble/hashes/utils.js'

export type BtcNetwork = 'mainnet' | 'testnet4'
export type ScriptType = 'p2wpkh' | 'p2tr'

const HRP: Record<BtcNetwork, string> = { mainnet: 'bc', testnet4: 'tb' }

/** Extended public key version bytes. `xpub`/`tpub` are script-agnostic; `zpub`/`vpub` mean BIP84. */
const PREFIXES: Record<BtcNetwork, Record<string, { version: number; implies?: ScriptType }>> = {
  mainnet: { xpub: { version: 0x0488b21e }, zpub: { version: 0x04b24746, implies: 'p2wpkh' } },
  testnet4: { tpub: { version: 0x043587cf }, vpub: { version: 0x045f1cf6, implies: 'p2wpkh' } },
}

const b58check = createBase58check(sha256)
const hash160 = (b: Uint8Array): Uint8Array => ripemd160(sha256(b))

export interface ParsedXpub {
  prefix: string
  network: BtcNetwork
  hd: HDKey
  /** Account-level key: depth 3 (`m/purpose'/coin'/account'`). */
  depth: number
  /** Parent fingerprint as 8 hex, as wallets display next to the account key. */
  parentFingerprint: string
}

export class BtcKeyError extends Error {}

/** Parses an account-level extended public key for `network`, checked against the chosen script type. */
export function parseXpub(value: string, network: BtcNetwork, scriptType: ScriptType): ParsedXpub {
  const s = value.trim()
  const prefix = s.slice(0, 4)
  const known = PREFIXES[network][prefix]
  if (!known) {
    const other = (Object.keys(PREFIXES) as BtcNetwork[]).find((n) => n !== network && PREFIXES[n][prefix])
    if (other) throw new BtcKeyError(`This is a ${other === 'mainnet' ? 'mainnet' : 'testnet'} key (${prefix}); this page is for Bitcoin ${network === 'mainnet' ? 'mainnet' : 'testnet4'}.`)
    if (/^[xyztuv]prv/.test(prefix)) throw new BtcKeyError('This is a PRIVATE key. Never paste it anywhere. Paste the account public key (xpub/zpub, or tpub/vpub on testnet).')
    throw new BtcKeyError(`Unrecognised key prefix "${prefix}". Expected ${Object.keys(PREFIXES[network]).join(' or ')}.`)
  }
  if (known.implies && known.implies !== scriptType) throw new BtcKeyError(`A ${prefix} key is a native SegWit (p2wpkh) account; you chose ${scriptType}.`)
  let raw: Uint8Array
  try {
    raw = b58check.decode(s)
  } catch {
    throw new BtcKeyError('The key is mistyped (checksum failed).')
  }
  if (raw.length !== 78) throw new BtcKeyError('The key has the wrong length.')
  let hd: HDKey
  try {
    hd = HDKey.fromExtendedKey(s, { private: 0, public: known.version })
  } catch (e) {
    throw new BtcKeyError(`Not a valid extended public key (${e instanceof Error ? e.message : String(e)}).`)
  }
  if (hd.privateKey) throw new BtcKeyError('This is a private key.')
  if (hd.depth !== 3) throw new BtcKeyError(`Expected an account-level key (depth 3, like m/84'/0'/0'); this one has depth ${hd.depth}. Export the account public key from your wallet.`)
  return { prefix, network, hd, depth: hd.depth, parentFingerprint: hd.parentFingerprint.toString(16).padStart(8, '0') }
}

/** BIP86 key-path-only output key: x(P + H_TapTweak(x(P))·G). */
function taprootOutputKey(compressedPub: Uint8Array): Uint8Array {
  const x = compressedPub.slice(1, 33)
  const P = schnorr.utils.lift_x(BigInt('0x' + bytesToHex(x)))
  const t = BigInt('0x' + bytesToHex(schnorr.utils.taggedHash('TapTweak', x)))
  const n = secp256k1.Point.CURVE().n
  if (t >= n) throw new BtcKeyError('tweak out of range')
  const Q = P.add(secp256k1.Point.BASE.multiply(t))
  return Q.toBytes(true).slice(1)
}

export function addressFromPubkey(pub: Uint8Array, scriptType: ScriptType, network: BtcNetwork): string {
  if (scriptType === 'p2wpkh') return bech32.encode(HRP[network], [0, ...bech32.toWords(hash160(pub))])
  return bech32m.encode(HRP[network], [1, ...bech32m.toWords(taprootOutputKey(pub))])
}

/** Address at `chain/index` (0 = receive, 1 = change) under an account key. */
export function deriveAddress(x: ParsedXpub, scriptType: ScriptType, chain: 0 | 1, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new BtcKeyError('bad index')
  const pub = x.hd.deriveChild(chain).deriveChild(index).publicKey
  if (!pub) throw new BtcKeyError('derivation failed')
  return addressFromPubkey(pub, scriptType, x.network)
}

export const pathOf = (scriptType: ScriptType, network: BtcNetwork, chain: 0 | 1, index: number): string =>
  `m/${scriptType === 'p2wpkh' ? 84 : 86}'/${network === 'mainnet' ? 0 : 1}'/0'/${chain}/${index}`

export interface ParsedAddress {
  address: string
  scriptType: ScriptType
}

/**
 * Validates a destination address: bech32 v0 20-byte (p2wpkh) or bech32m v1 32-byte (p2tr), with the
 * network's prefix. Legacy, nested-SegWit and p2wsh addresses are refused (one less thing to get wrong;
 * Garden's measured miner costs are for these two types).
 */
export function parseBtcAddress(value: string, network: BtcNetwork): ParsedAddress {
  const s = value.trim()
  const lower = s.toLowerCase()
  const hrp = HRP[network]
  const otherHrp = HRP[network === 'mainnet' ? 'testnet4' : 'mainnet']
  if (lower.startsWith(otherHrp + '1') && !lower.startsWith(hrp + '1')) throw new BtcKeyError(`This is a ${network === 'mainnet' ? 'testnet' : 'mainnet'} address; this page is for Bitcoin ${network === 'mainnet' ? 'mainnet' : 'testnet4'}.`)
  if (!lower.startsWith(hrp + '1')) throw new BtcKeyError(`Expected a native SegWit or Taproot address starting with ${hrp}1.`)
  if (s !== lower && s !== s.toUpperCase()) throw new BtcKeyError('Mixed-case address.')
  const v0 = (() => {
    try {
      return bech32.decode(lower as `${string}1${string}`, 90)
    } catch {
      return undefined
    }
  })()
  if (v0 && v0.words[0] === 0) {
    const prog = bech32.fromWords(v0.words.slice(1))
    if (prog.length === 20) return { address: lower, scriptType: 'p2wpkh' }
    throw new BtcKeyError('p2wsh (script) addresses are not supported as a destination.')
  }
  const v1 = (() => {
    try {
      return bech32m.decode(lower as `${string}1${string}`, 90)
    } catch {
      return undefined
    }
  })()
  if (v1 && v1.words[0] === 1 && bech32m.fromWords(v1.words.slice(1)).length === 32) return { address: lower, scriptType: 'p2tr' }
  throw new BtcKeyError('Not a valid address (checksum or format).')
}

/** Short checksum shown next to a saved key so a swapped key is noticed (first 8 hex of sha256). */
export const keyChecksum = (value: string): string => bytesToHex(sha256(new TextEncoder().encode(value.trim()))).slice(0, 8)
