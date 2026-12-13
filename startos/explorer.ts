import { readFile, writeFile } from 'node:fs/promises'
import { z } from '@start9labs/start-sdk'
import { i18n } from './i18n'
import { LineBuffer, asObject, formatHostPort, truncate } from './utils'

const SESSION_STATS_PATH = '/tmp/nethermind-session-stats.json'

const PROCESSED_SINGLE_RE = /\|\s*Processed\s+(\d+)\s*\|\s*([\d.]+)\s*ms/i
const PROCESSED_BATCH_RE =
  /\|\s*Processed\s+(\d+)\s*\.\.\.\s*(\d+)\s*\|\s*([\d.]+)\s*ms/i
// The lookbehind stops the number from being retried at every digit of a long run.
const BLOCK_TXS_RE =
  /\|\s*Blocks?\b.*?(?<![\d.])([\d.]+)\s*MGas\s*\|\s*([\d,]+)\s*txs/i
const BLOCK_THROUGHPUT_RE =
  /\|\s*Block throughput\s+([\d.]+)\s*MGas\/s.*?\|\s*blobs\s+(\d+)/i

const sessionStatsShape = z.object({
  startedAt: z.string(),
  blocksValidated: z.number(),
  singleBlocksTimed: z.number(),
  txsVerified: z.number(),
  blobsValidated: z.number(),
  totalMGas: z.number(),
  totalProcessMs: z.number(),
  minBlockMs: z.number().nullable(),
  maxBlockMs: z.number().nullable(),
  peakMGasPerSec: z.number().nullable(),
})

export class SessionStatsTracker {
  private readonly lines = new LineBuffer()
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
  private lastPersistedAt = 0

  feed(chunk: Buffer | string): void {
    for (const line of this.lines.push(chunk)) this.parseLine(line)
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
      )
        this.blocksValidated += end - start + 1
      return
    }

    const proc = PROCESSED_SINGLE_RE.exec(line)
    if (proc) {
      const ms = Number(proc[2])
      if (
        Number.isSafeInteger(Number(proc[1])) &&
        Number.isFinite(ms) &&
        ms >= 0
      ) {
        this.blocksValidated++
        this.singleBlocksTimed++
        this.totalProcessMs += ms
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
      if (Number.isFinite(mgasPerSec))
        this.peakMGasPerSec = Math.max(this.peakMGasPerSec ?? 0, mgasPerSec)
      if (Number.isFinite(blobs)) this.blobsValidated += blobs
    }
  }

  async persist(force = false): Promise<void> {
    const now = Date.now()
    if (!force && now - this.lastPersistedAt < 12_000) return
    this.lastPersistedAt = now
    const stats: z.infer<typeof sessionStatsShape> = {
      startedAt: this.startedAt,
      blocksValidated: this.blocksValidated,
      singleBlocksTimed: this.singleBlocksTimed,
      txsVerified: this.txsVerified,
      blobsValidated: this.blobsValidated,
      totalMGas: Math.round(this.totalMGas * 100) / 100,
      totalProcessMs: Math.round(this.totalProcessMs * 10) / 10,
      minBlockMs: this.minBlockMs,
      maxBlockMs: this.maxBlockMs,
      peakMGasPerSec: this.peakMGasPerSec,
    }
    await writeFile(SESSION_STATS_PATH, JSON.stringify(stats), 'utf8').catch(
      () => {},
    )
  }
}

export async function readSessionStats() {
  try {
    return sessionStatsShape.parse(
      JSON.parse(await readFile(SESSION_STATS_PATH, 'utf8')),
    )
  } catch {
    return null
  }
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
  return truncate(s, 16, '…')
}

// devp2p client name, e.g. `Geth/v1.15.5-stable-abc/linux-amd64/go1.23.4`
export function parseClientInfo(name: unknown) {
  if (typeof name !== 'string') {
    return { family: 'Unknown', version: '—', osArch: '—' }
  }
  const parts = name
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    return { family: 'Unknown', version: '—', osArch: '—' }
  }

  const rawFamily = parts[0]
  const matched = KNOWN_CLIENTS.find(([re]) => re.test(rawFamily))
  const family = matched ? matched[1] : truncate(rawFamily, 14)

  const verToken = parts.slice(1).find((p) => /^v?\d+\.\d+/.test(p))
  let version = '—'
  if (verToken) {
    const clean = /^v?(\d+\.\d+(?:\.\d+)?)/.exec(verToken)
    version = clean ? `v${clean[1]}` : truncate(verToken, 12)
  }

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

export function parsePeerAddress(
  remoteAddress: unknown,
  enode: unknown,
): string {
  const candidates: string[] = []
  if (typeof remoteAddress === 'string' && remoteAddress.trim())
    candidates.push(remoteAddress.trim())
  if (typeof enode === 'string') {
    const m = /@([^?]+)$/.exec(enode.trim())
    if (m) candidates.push(m[1])
  }

  for (const addr of candidates) {
    const v6 = /^\[([^\]]+)\]:(\d+)$/.exec(addr)
    if (v6) return formatHostPort(v6[1].replace(/^::ffff:/i, ''), v6[2])
    if (/^[^:]+:\d+$/.test(addr)) return addr
  }
  return '—'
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

export function renderBar(ratio: number, width = 16): string {
  const clamped = Math.min(1, Math.max(0, ratio))
  const filled = Math.round(clamped * width)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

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

export function decodeBuilder(extraDataHex: unknown): string {
  if (
    typeof extraDataHex !== 'string' ||
    !/^0x(?:[0-9a-f]{2})+$/i.test(extraDataHex)
  )
    return i18n('Unlabeled')
  const text = Buffer.from(extraDataHex.slice(2), 'hex').toString('latin1')
  if (/[^\x20-\x7e]/.test(text)) return i18n('Unlabeled')
  const printable = text.trim()
  if (!printable) return i18n('Unlabeled')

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
  if (/nethermind/i.test(printable))
    return i18n('${name} (local)', { name: 'Nethermind' })
  if (/geth/i.test(printable)) return i18n('${name} (local)', { name: 'Geth' })
  if (/reth/i.test(printable)) return i18n('${name} (local)', { name: 'Reth' })
  return truncate(printable, 20, '…')
}

export function formatGwei(wei: bigint): string {
  if (wei === 0n) return '0 gwei'
  const gweiFloat = Number(wei) / 1e9
  if (gweiFloat < 0.001) return `${wei.toString()} wei`
  if (gweiFloat < 0.1) return `${gweiFloat.toFixed(4)} gwei`
  if (gweiFloat < 10) return `${gweiFloat.toFixed(3)} gwei`
  return `${gweiFloat.toFixed(1)} gwei`
}

export function formatEth(wei: bigint): string {
  if (wei === 0n) return '0 ETH'
  const ethFloat = Number(wei) / 1e18
  if (ethFloat < 0.000001) return `${ethFloat.toExponential(2)} ETH`
  if (ethFloat < 0.001) return `${ethFloat.toFixed(6)} ETH`
  if (ethFloat < 1) return `${ethFloat.toFixed(5)} ETH`
  return `${ethFloat.toFixed(4)} ETH`
}
