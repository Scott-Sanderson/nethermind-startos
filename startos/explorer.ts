import { readFile, writeFile } from 'node:fs/promises'
import { WALLET_RPC_PORT, asObject } from './utils'

export const SESSION_STATS_PATH = '/tmp/nethermind-session-stats.json'

const MAX_PARTIAL_CHARS = 8192
const ANSI_RE = /\x1b\[[0-9;]*m/g
const PROCESSED_SINGLE_RE = /\|\s*Processed\s+(\d+)\s*\|\s*([\d.]+)\s*ms/i
const PROCESSED_BATCH_RE =
  /\|\s*Processed\s+(\d+)\s*\.\.\.\s*(\d+)\s*\|\s*([\d.]+)\s*ms/i
const BLOCK_TXS_RE = /\|\s*Blocks?\b.*?([\d.]+)\s*MGas\s*\|\s*([\d,]+)\s*txs/i
const BLOCK_THROUGHPUT_RE =
  /\|\s*Block throughput\s+([\d.]+)\s*MGas\/s.*?\|\s*blobs\s+(\d+)/i

export type SessionStats = {
  startedAt: string
  updatedAt: string
  blocksValidated: number
  singleBlocksTimed: number
  txsVerified: number
  blobsValidated: number
  totalMGas: number
  totalProcessMs: number
  minBlockMs: number | null
  maxBlockMs: number | null
  peakMGasPerSec: number | null
  lastBlockNumber: number | null
}

/**
 * Accumulates lightweight session validation statistics from Nethermind's live
 * stdout block-processing telemetry (`Processed`, `Block ... MGas | txs`,
 * `Block throughput ... blobs`) and periodically persists them to an ephemeral
 * `/tmp` JSON file for the Explorer actions.
 */
export class SessionStatsTracker {
  private partial = ''
  private readonly startedAt = new Date().toISOString()
  private blocksValidated = 0
  private singleBlocksTimed = 0
  private txsVerified = 0
  private blobsValidated = 0
  private totalMGas = 0
  private totalProcessMs = 0
  private minBlockMs: number | null = null
  private maxBlockMs: number | null = null
  private peakMGasPerSec: number | null = null
  private lastBlockNumber: number | null = null
  private lastPersistedAt = 0

  feed(chunk: Buffer | string): void {
    const text = this.partial + chunk.toString()
    const lines = text.split(/\r?\n/)
    const tail = lines.pop() ?? ''
    this.partial =
      tail.length > MAX_PARTIAL_CHARS ? tail.slice(-MAX_PARTIAL_CHARS) : tail
    for (const raw of lines) {
      if (raw.trim().length > 0) {
        this.parseLine(raw.replace(ANSI_RE, ''))
      }
    }
  }

  private parseLine(line: string): void {
    const batch = PROCESSED_BATCH_RE.exec(line)
    if (batch) {
      const start = Number(batch[1])
      const end = Number(batch[2])
      if (
        Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        end >= start
      ) {
        this.blocksValidated += end - start + 1
        this.lastBlockNumber = end
      }
      return
    }

    const proc = PROCESSED_SINGLE_RE.exec(line)
    if (proc) {
      const blockNum = Number(proc[1])
      const ms = Number(proc[2])
      if (Number.isSafeInteger(blockNum) && Number.isFinite(ms) && ms >= 0) {
        this.blocksValidated++
        this.singleBlocksTimed++
        this.totalProcessMs += ms
        this.lastBlockNumber = blockNum
        this.minBlockMs =
          this.minBlockMs === null ? ms : Math.min(this.minBlockMs, ms)
        this.maxBlockMs =
          this.maxBlockMs === null ? ms : Math.max(this.maxBlockMs, ms)
      }
      return
    }

    const blockTxs = BLOCK_TXS_RE.exec(line)
    if (blockTxs) {
      const mgas = Number(blockTxs[1])
      const txs = Number(blockTxs[2].replace(/,/g, ''))
      if (Number.isFinite(mgas)) this.totalMGas += mgas
      if (Number.isFinite(txs)) this.txsVerified += txs
      return
    }

    const throughput = BLOCK_THROUGHPUT_RE.exec(line)
    if (throughput) {
      const mgasPerSec = Number(throughput[1])
      const blobs = Number(throughput[2])
      if (Number.isFinite(mgasPerSec)) {
        this.peakMGasPerSec =
          this.peakMGasPerSec === null
            ? mgasPerSec
            : Math.max(this.peakMGasPerSec, mgasPerSec)
      }
      if (Number.isFinite(blobs)) this.blobsValidated += blobs
    }
  }

  snapshot(): SessionStats {
    return {
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
      blocksValidated: this.blocksValidated,
      singleBlocksTimed: this.singleBlocksTimed,
      txsVerified: this.txsVerified,
      blobsValidated: this.blobsValidated,
      totalMGas: Math.round(this.totalMGas * 100) / 100,
      totalProcessMs: Math.round(this.totalProcessMs * 10) / 10,
      minBlockMs: this.minBlockMs,
      maxBlockMs: this.maxBlockMs,
      peakMGasPerSec: this.peakMGasPerSec,
      lastBlockNumber: this.lastBlockNumber,
    }
  }

  async persist(force = false): Promise<void> {
    const now = Date.now()
    if (!force && now - this.lastPersistedAt < 12_000) return
    this.lastPersistedAt = now
    try {
      await writeFile(
        SESSION_STATS_PATH,
        JSON.stringify(this.snapshot()),
        'utf8',
      )
    } catch {
      // Ephemeral stats write is best-effort.
    }
  }
}

export async function readSessionStats(): Promise<SessionStats | null> {
  try {
    const raw = await readFile(SESSION_STATS_PATH, 'utf8')
    return JSON.parse(raw) as SessionStats
  } catch {
    return null
  }
}

export async function localRpc(
  method: string,
  params: unknown[] = [],
  port = WALLET_RPC_PORT,
  timeoutMs = 8000,
): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`)
  const body = (await response.json()) as {
    result?: unknown
    error?: { message?: string }
  }
  if (body.error || body.result === undefined) {
    throw new Error(body.error?.message || 'RPC error')
  }
  return body.result
}

export function parseHexBigInt(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) return null
  try {
    return BigInt(value)
  } catch {
    return null
  }
}

export function parseHexNumber(value: unknown): number | null {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) return null
  const n = parseInt(value.slice(2), 16)
  return Number.isSafeInteger(n) ? n : null
}

/**
 * Convert an ISO 3166-1 alpha-2 country code (e.g. `US`, `DE`) into its
 * Unicode flag emoji (`🇺🇸`, `🇩🇪`).
 */
export function countryCodeToFlag(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '🌐'
  const upper = code.toUpperCase()
  return String.fromCodePoint(
    0x1f1e6 + upper.charCodeAt(0) - 65,
    0x1f1e6 + upper.charCodeAt(1) - 65,
  )
}

export type ParsedClient = {
  family: string
  version: string
  osArch: string
}

const KNOWN_CLIENTS: Array<[RegExp, string]> = [
  [/^reth$/i, 'Reth'],
  [/^geth$/i, 'Geth'],
  [/^nethermind$/i, 'Nethermind'],
  [/^besu$/i, 'Besu'],
  [/^erigon$/i, 'Erigon'],
  [/^ethrex$/i, 'Ethrex'],
  [/^observer$/i, 'Observer'],
  [/^openethereum$/i, 'OpenEthereum'],
  [/^bor$/i, 'Bor'],
]

function normalizeOsArch(raw: string): string {
  const s = raw.trim()
  if (!s) return '—'
  if (/x86_64.*linux|linux.*(?:x86_64|amd64|x64)/i.test(s)) return 'linux/amd64'
  if (/aarch64.*linux|linux.*(?:aarch64|arm64)/i.test(s)) return 'linux/arm64'
  if (/darwin.*(?:arm64|aarch64)|(?:arm64|aarch64).*darwin/i.test(s))
    return 'macos/arm64'
  if (/darwin.*(?:x86_64|amd64)|(?:x86_64|amd64).*darwin/i.test(s))
    return 'macos/amd64'
  if (/windows.*(?:x86_64|amd64|x64)|(?:x86_64|amd64|x64).*windows/i.test(s))
    return 'win/amd64'
  return s.length > 16 ? `${s.slice(0, 15)}…` : s
}

/**
 * Parse a devp2p client user-agent string such as:
 * - `reth/v2.8.1-d763342/x86_64-unknown-linux-gnu`
 * - `Geth/v1.15.5-stable-abc/linux-amd64/go1.23.4`
 * - `Nethermind/v2.2.2+abc/linux-x64/dotnet9.0`
 */
export function parseClientInfo(name: unknown): ParsedClient {
  if (typeof name !== 'string' || !name.trim()) {
    return { family: 'Unknown', version: '—', osArch: '—' }
  }
  const parts = name
    .trim()
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    return { family: 'Unknown', version: '—', osArch: '—' }
  }

  const rawFamily = parts[0]
  const matched = KNOWN_CLIENTS.find(([re]) => re.test(rawFamily))
  const family = matched ? matched[1] : rawFamily.slice(0, 14)

  // Find version token (starts with v\d or \d.\d).
  const verToken = parts.slice(1).find((p) => /^v?\d+\.\d+/.test(p))
  let version = '—'
  if (verToken) {
    const clean = /^v?(\d+\.\d+(?:\.\d+)?)/.exec(verToken)
    version = clean ? `v${clean[1]}` : verToken.slice(0, 12)
  }

  // Find OS/arch token.
  const osToken = parts
    .slice(1)
    .find((p) =>
      /(?:linux|darwin|macos|windows|freebsd|amd64|x86_64|arm64|aarch64|x64)/i.test(
        p,
      ),
    )
  const osArch = osToken ? normalizeOsArch(osToken) : '—'

  return { family, version, osArch }
}

/**
 * Extract host IP and port from `network.remoteAddress` (supports IPv4 `ip:port`
 * and bracketed IPv6 `[addr]:port`), falling back to `enode://...@ip:port`.
 */
export function parsePeerAddress(
  remoteAddress: unknown,
  enode: unknown,
): { ip: string; port: string; display: string } {
  const candidates: string[] = []
  if (typeof remoteAddress === 'string' && remoteAddress.trim()) {
    candidates.push(remoteAddress.trim())
  }
  if (typeof enode === 'string') {
    const m = /@([^?]+)$/.exec(enode.trim())
    if (m) candidates.push(m[1])
  }

  for (const addr of candidates) {
    const v6 = /^\[([^\]]+)\]:(\d+)$/.exec(addr)
    if (v6) {
      const ip = v6[1].replace(/^::ffff:/i, '')
      return { ip, port: v6[2], display: `${ip}:${v6[2]}` }
    }
    const v4 = /^([^:]+):(\d+)$/.exec(addr)
    if (v4) {
      return { ip: v4[1], port: v4[2], display: `${v4[1]}:${v4[2]}` }
    }
  }
  return { ip: '', port: '', display: '—' }
}

export function formatPeerProtocol(protocols: unknown, caps: unknown): string {
  const protoObj = asObject(protocols)
  const ethObj = asObject(protoObj?.eth)
  const ethVer =
    typeof ethObj?.version === 'number' ? `eth/${ethObj.version}` : null
  const hasSnap = Boolean(asObject(protoObj?.snap))

  if (ethVer) return hasSnap ? `${ethVer} +snap` : ethVer

  if (Array.isArray(caps)) {
    const strings = caps.filter((c): c is string => typeof c === 'string')
    const ethCaps = strings
      .map((c) => /^eth\/(\d+)$/i.exec(c))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => Number(m[1]))
      .sort((a, b) => b - a)
    const snapCap = strings.some((c) => /^snap\//i.test(c))
    if (ethCaps.length > 0) {
      return snapCap ? `eth/${ethCaps[0]} +snap` : `eth/${ethCaps[0]}`
    }
  }
  return '—'
}

export type GeoInfo = {
  country: string
  countryCode: string
  city: string
  isp: string
  hosting: boolean
}

function isPublicRoutableIp(ip: string): boolean {
  if (!ip) return false
  if (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    ip.startsWith('169.254.') ||
    ip.startsWith('fc') ||
    ip.startsWith('fd') ||
    ip.startsWith('fe80:')
  ) {
    return false
  }
  const m172 = /^172\.(\d+)\./.exec(ip)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return false
  return true
}

/**
 * On-demand batch GeoIP lookup via `ip-api.com/batch` (up to 100 IPs per POST).
 * Called only when the user explicitly runs the Connected Peers action, never
 * in background polling. Returns `{ results, available }` and degrades cleanly
 * if the endpoint is unreachable or rate-limited.
 */
export async function lookupPeerGeo(
  ips: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ results: Map<string, GeoInfo>; available: boolean }> {
  const unique = [...new Set(ips.filter(isPublicRoutableIp))]
  const results = new Map<string, GeoInfo>()
  if (unique.length === 0) return { results, available: true }

  let anySucceeded = false
  for (let i = 0; i < unique.length; i += 100) {
    const batch = unique.slice(i, i + 100)
    try {
      const res = await fetchImpl(
        'http://ip-api.com/batch?fields=status,query,country,countryCode,city,isp,hosting',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(batch),
          signal: AbortSignal.timeout(6000),
        },
      )
      if (!res.ok) continue
      const payload = (await res.json()) as unknown
      if (!Array.isArray(payload)) continue
      anySucceeded = true
      for (const item of payload) {
        const obj = asObject(item)
        if (!obj || obj.status !== 'success') continue
        const query = typeof obj.query === 'string' ? obj.query : ''
        const countryCode =
          typeof obj.countryCode === 'string' ? obj.countryCode : ''
        const country = typeof obj.country === 'string' ? obj.country : ''
        const city = typeof obj.city === 'string' ? obj.city : ''
        const isp = typeof obj.isp === 'string' ? obj.isp : ''
        const hosting = Boolean(obj.hosting)
        if (query && countryCode) {
          results.set(query, { country, countryCode, city, isp, hosting })
        }
      }
    } catch {
      // Best-effort: fail silently and let the caller render peers without geo.
    }
  }
  return { results, available: anySucceeded }
}

/**
 * Render a fixed-width Unicode bar (e.g. `████████░░░░`).
 */
export function renderBar(ratio: number, width = 16): string {
  const clamped = Math.min(1, Math.max(0, ratio))
  const filled = Math.round(clamped * width)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

/**
 * Render an 8-level Unicode sparkline from a series of numbers.
 */
export function renderSparkline(values: readonly number[]): string {
  if (values.length === 0) return '—'
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min
  return values
    .map((v) => {
      if (span <= 0) return SPARK_CHARS[3]
      const idx = Math.min(
        SPARK_CHARS.length - 1,
        Math.max(0, Math.round(((v - min) / span) * (SPARK_CHARS.length - 1))),
      )
      return SPARK_CHARS[idx]
    })
    .join('')
}

/**
 * Decode a block's `extraData` hex string into a clean builder label.
 */
export function decodeBuilder(extraDataHex: unknown): string {
  if (typeof extraDataHex !== 'string' || !/^0x[0-9a-f]*$/i.test(extraDataHex))
    return 'Unlabeled'
  const hex = extraDataHex.slice(2)
  if (hex.length === 0) return 'Unlabeled'
  const bytes = Buffer.from(hex, 'hex')
  const printable = bytes
    .toString('utf8')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
  if (!printable) return 'Unlabeled'

  if (/titan/i.test(printable)) return 'Titan'
  if (/buildernet/i.test(printable)) return 'BuilderNet'
  if (/ultrasound/i.test(printable)) return 'Ultra Sound'
  if (/quasar/i.test(printable)) return 'Quasar'
  if (/beaverbuild/i.test(printable)) return 'beaverbuild'
  if (/rsync/i.test(printable)) return 'rsync'
  if (/flashbots/i.test(printable)) return 'Flashbots'
  if (/builder\+|btcs/i.test(printable)) return 'Builder+'
  if (/jetbldr/i.test(printable)) return 'JetBldr'
  if (/bloXroute/i.test(printable)) return 'bloXroute'
  if (/nethermind/i.test(printable)) return 'Nethermind (local)'
  if (/geth/i.test(printable)) return 'Geth (local)'
  if (/reth/i.test(printable)) return 'Reth (local)'
  return printable.length > 20 ? `${printable.slice(0, 19)}…` : printable
}

/**
 * Format wei as gwei with adaptive precision (`0.38 gwei`, `12.4 gwei`, `<0.001 gwei`).
 */
export function formatGwei(wei: bigint): string {
  if (wei === 0n) return '0 gwei'
  const gweiFloat = Number(wei) / 1e9
  if (gweiFloat < 0.001) return `${wei.toString()} wei`
  if (gweiFloat < 0.1) return `${gweiFloat.toFixed(4)} gwei`
  if (gweiFloat < 10) return `${gweiFloat.toFixed(3)} gwei`
  return `${gweiFloat.toFixed(1)} gwei`
}

/**
 * Format wei as ETH with clean precision (e.g. `0.00482 ETH`, `0.000012 ETH`).
 */
export function formatEth(wei: bigint): string {
  if (wei === 0n) return '0 ETH'
  const ethFloat = Number(wei) / 1e18
  if (ethFloat < 0.000001) return `${ethFloat.toExponential(2)} ETH`
  if (ethFloat < 0.001) return `${ethFloat.toFixed(6)} ETH`
  if (ethFloat < 1) return `${ethFloat.toFixed(5)} ETH`
  return `${ethFloat.toFixed(4)} ETH`
}
