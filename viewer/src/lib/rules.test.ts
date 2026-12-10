/**
 * Source and build rules: never signMessage/signTypedData (T21), worker/Garden data as text only,
 * storage only through storage.ts (namespaced), CSP without inline scripts, and the N4 guard: a
 * build with any VITE_*SN_MAIN* override FAILS.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')
const SRC = join(ROOT, 'src')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : []
  })
const sources = files(SRC).map((p) => ({ p: relative(ROOT, p), text: readFileSync(p, 'utf8') }))
const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
const storageSrc = (): string => sources.find((s) => /lib[\\/]storage\.ts$/.test(s.p))!.text

describe('source rules', () => {
  it('never asks the wallet to sign a message (T21)', () => {
    for (const s of sources) {
      const code = s.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') // comments may name the rule
      expect(code, s.p).not.toMatch(/signMessage|signTypedData|wallet_signTypedData/)
    }
  })
  it('renders no HTML from data (worker and Garden text stays text)', () => {
    for (const s of sources) expect(s.text, s.p).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write/)
  })
  it('touches localStorage only in storage.ts, under the namespace', () => {
    for (const s of sources) if (!/lib[\\/]storage\.ts$/.test(s.p)) expect(stripComments(s.text), s.p).not.toMatch(/localStorage|sessionStorage|indexedDB\./)
    expect(storageSrc()).toMatch(/\$\{NS\}settings/)
  })
  it('the registry and RPC list never come from storage', () => {
    expect(stripComments(storageSrc())).not.toMatch(/registry|rpcUrl/i)
  })
})

function viteBuild(env: Record<string, string>): { status: number | null; out: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dca-build-'))
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 240_000,
  })
  return { status: r.status, out: `${r.stdout}\n${r.stderr}`, dir }
}

describe('build', () => {
  it('fails on VITE_DCA_REGISTRY_SN_MAIN (N4)', () => {
    const r = viteBuild({ VITE_DCA_REGISTRY_SN_MAIN: '0x1234' })
    expect(r.status).not.toBe(0)
    expect(r.out).toMatch(/cannot be overridden from the environment \(N4\)/)
  }, 240_000)

  it('emits a relative-base page with a CSP and no inline scripts', () => {
    const r = viteBuild({})
    expect(r.status, r.out).toBe(0)
    const html = readFileSync(join(r.dir, 'index.html'), 'utf8')
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1]
    expect(csp).toBeDefined()
    expect(csp).toMatch(/script-src 'self'(;|$)/)
    expect(csp).toMatch(/style-src 'self'(;|$)/)
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/)
    expect(csp).toMatch(/connect-src 'self' wss: .*https:\/\/starknet-sepolia-rpc\.publicnode\.com/)
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(m[2].trim(), 'inline script').toBe('')
      expect(m[1]).toMatch(/src="\.\/assets\//)
    }
    expect(html).not.toMatch(/(src|href)="\/(?!\/)/) // no absolute asset paths
    // braavos.html differs in exactly one directive: inline scripts, for the Braavos app's wallet injection.
    const bhtml = readFileSync(join(r.dir, 'braavos.html'), 'utf8')
    const bcsp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(bhtml)?.[1]
    expect(bcsp).toBe(csp!.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"))
    expect(bcsp).not.toMatch(/unsafe-eval/)
    for (const m of bhtml.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) expect(m[2].trim(), 'inline script in braavos.html').toBe('')
    const js = readdirSync(join(r.dir, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(r.dir, 'assets', f), 'utf8')).join('\n')
    expect(js).not.toMatch(/\beval\(/)
    expect(js).not.toMatch(/https:\/\/(fonts\.googleapis|cdn\.|unpkg|jsdelivr)/)
  }, 240_000)
})

