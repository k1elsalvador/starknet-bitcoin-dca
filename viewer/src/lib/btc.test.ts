import { describe, expect, it } from 'vitest'
import { BtcKeyError, deriveAddress, parseBtcAddress, parseXpub, pathOf } from './btc'

// BIP84 / BIP86 published vectors (mnemonic "abandon abandon ... about").
const BIP84_ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs'
const BIP84_VPUB = 'vpub5Y6cjg78GGuNLsaPhmYsiw4gYX3HoQiRBiSwDaBXKUafCt9bNwWQiitDk5VZ5BVxYnQdwoTyXSs2JHRPAgjAvtbBrf8ZhDYe2jWAqvZVnsc'
const BIP86_XPUB = 'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ'
// The Phase 5 testnet4 test wallet (derived independently with bitcoinjs-lib; handoff/bitcoin-nostr-bridge-history.md §9).
const TEST_TPUB = 'tpubDDW4J9zNWajER9qAhJWJax2fwsYH1M4Gr8QCoUQWrBUjgdgkXvCxmnJMsqQFQLDaaYgVm5TnbUogjdVmqQopTHZi2cMcqKwm4RXFpeNwfGR'

describe('xpub derivation', () => {
  it('BIP84 mainnet vector', () => {
    const x = parseXpub(BIP84_ZPUB, 'mainnet', 'p2wpkh')
    expect(deriveAddress(x, 'p2wpkh', 0, 0)).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(deriveAddress(x, 'p2wpkh', 0, 1)).toBe('bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g')
    expect(deriveAddress(x, 'p2wpkh', 1, 0)).toBe('bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el')
  })
  it('BIP84 testnet vector', () => {
    const x = parseXpub(BIP84_VPUB, 'testnet4', 'p2wpkh')
    expect(deriveAddress(x, 'p2wpkh', 0, 0)).toBe('tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl')
  })
  it('BIP86 taproot vector', () => {
    const x = parseXpub(BIP86_XPUB, 'mainnet', 'p2tr')
    expect(deriveAddress(x, 'p2tr', 0, 0)).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')
    expect(deriveAddress(x, 'p2tr', 0, 1)).toBe('bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh')
    expect(deriveAddress(x, 'p2tr', 1, 0)).toBe('bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7')
  })
  it('tpub exported for a BIP84 account, with the script type chosen explicitly', () => {
    const x = parseXpub(TEST_TPUB, 'testnet4', 'p2wpkh')
    expect(deriveAddress(x, 'p2wpkh', 0, 0)).toBe('tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3')
    expect(deriveAddress(x, 'p2wpkh', 0, 1)).toBe('tb1qnxe4umj732ztjmqn4pkdtrxqyxqvkrw5d5g4tq')
    expect(pathOf('p2wpkh', 'testnet4', 0, 1)).toBe("m/84'/1'/0'/0/1")
  })
  it('refuses wrong network, private keys, typos, non-account depth and prefix/script conflicts', () => {
    expect(() => parseXpub(BIP84_ZPUB, 'testnet4', 'p2wpkh')).toThrow(/mainnet key/)
    expect(() => parseXpub(TEST_TPUB, 'mainnet', 'p2wpkh')).toThrow(/testnet key/)
    expect(() => parseXpub('xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu', 'mainnet', 'p2wpkh')).toThrow(/PRIVATE/)
    expect(() => parseXpub(BIP84_ZPUB.slice(0, -1) + 'x', 'mainnet', 'p2wpkh')).toThrow(BtcKeyError)
    expect(() => parseXpub(BIP84_ZPUB, 'mainnet', 'p2tr')).toThrow(/p2wpkh/)
    // BIP32 test vector 1 master xpub (depth 0)
    expect(() => parseXpub('xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8', 'mainnet', 'p2wpkh')).toThrow(/depth 0/)
  })
})

describe('destination address validation', () => {
  it('accepts p2wpkh and p2tr on the right network', () => {
    expect(parseBtcAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 'mainnet').scriptType).toBe('p2wpkh')
    expect(parseBtcAddress('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr', 'mainnet').scriptType).toBe('p2tr')
    expect(parseBtcAddress('TB1QQTU09MRALJZYJ00FV0FF9WNDN64KTUY9RQCTR3', 'testnet4').address).toBe('tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3')
  })
  it('refuses the other network, legacy, p2wsh, bad checksum and bech32/bech32m confusion', () => {
    expect(() => parseBtcAddress('tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', 'mainnet')).toThrow(/testnet address/)
    expect(() => parseBtcAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', 'testnet4')).toThrow(/mainnet address/)
    expect(() => parseBtcAddress('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', 'mainnet')).toThrow(/bc1/)
    expect(() => parseBtcAddress('bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', 'mainnet')).toThrow(/p2wsh/)
    expect(() => parseBtcAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyv', 'mainnet')).toThrow(/checksum/)
    // v1 program encoded with bech32 instead of bech32m (BIP350 invalid vector)
    expect(() => parseBtcAddress('bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd', 'mainnet')).toThrow(BtcKeyError)
  })
})
