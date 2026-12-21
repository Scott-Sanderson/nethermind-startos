import { randomBytes } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { isIPv6 } from 'node:net'
import { availableParallelism, totalmem } from 'node:os'
import { T, type healthFns } from '@start9labs/start-sdk'
import { sdk } from './sdk'

export const WALLET_RPC_PORT = 8545
export const ENGINE_API_PORT = 8551
export const DEFAULT_P2P_PORT = 30303

export const ENGINE_HOST_ID = 'engine-api'
export const WALLET_RPC_HOST_ID = 'wallet-rpc'
export const PEER_HOST_ID = 'execution-peers'
export const LOCAL_STORAGE_ID = '__local__'

const MiB = 1024 ** 2
const GiB = 1024 ** 3

// totalmem() inside the service container reads about 1 GiB below the host's RAM.
const HIGH_RAM_BYTES = 24 * GiB
const PREFERRED_RAM_BYTES = 48 * GiB

export const ROLLING_MIN_BYTES = 750 * GiB
export const POST_MERGE_MIN_BYTES = 1300 * GiB
export const FULL_HISTORY_MIN_BYTES = 1800 * GiB

export const DISK_CRITICAL_FREE_BYTES = 50 * GiB
export const DISK_PRUNING_FREE_BYTES = 250 * GiB

const MAX_LINE_BYTES = 2048
const EMPTY_LINE = Buffer.alloc(0)
const ANSI_RE = /\x1b\[[0-9;]*m/g
const MAX_INCOMPLETE_PERCENT = 99.9

export const adminRpcPort = (executionPort: number) =>
  executionPort === 8546 ? 8547 : 8546

export const walletRpcUpstreamPort = (executionPort: number) =>
  executionPort === 8548 ? 8549 : 8548

export const generateWalletRpcToken = () => randomBytes(32).toString('hex')

export const formatHostPort = (host: string, port: number | string) =>
  `${isIPv6(host) ? `[${host}]` : host}:${port}`

const usableSharedGrant = (grant: T.GrantedSharedVolume) =>
  !grant.readonly && grant.availability !== 'unavailable'

export function storageReady(
  selected: string | null | undefined,
  grants: readonly T.GrantedSharedVolume[],
): boolean {
  if (!selected) return false
  if (selected === LOCAL_STORAGE_ID) return true
  const grant = grants.find((volume) => volume.id === selected)
  return !!grant && usableSharedGrant(grant)
}

/** A network share is eligible only as the current selection. */
export function sharedStorageSelectionIssue(
  grant: T.GrantedSharedVolume | undefined,
  selected: string | null | undefined,
) {
  if (!grant || !usableSharedGrant(grant)) return 'unavailable'
  // StartOS mounts network shares with soft I/O timeouts.
  if (grant.kind === 'network' && grant.id !== selected) return 'network'
  return null
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export async function rpc(
  method: string,
  params: unknown[],
  port: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(8000)
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`)
  const body = asObject(await response.json())
  if (!body || body.error || body.result === undefined)
    throw new Error('RPC error')
  return body.result
}

/** One failed poll reports loading; the second in a row reports failure. Only a whole valid poll resets the count. */
export function retryRpcCheck(
  messages: { retry: string; failure: string },
  check: (signal: AbortSignal) => Promise<healthFns.HealthCheckResult>,
) {
  let consecutiveErrors = 0
  return async (signal: AbortSignal): Promise<healthFns.HealthCheckResult> => {
    try {
      const result = await check(signal)
      signal.throwIfAborted()
      consecutiveErrors = 0
      return result
    } catch {
      signal.throwIfAborted()
      return ++consecutiveErrors < 2
        ? { result: 'loading', message: messages.retry }
        : { result: 'failure', message: messages.failure }
    }
  }
}

const SLOT_SECONDS = 12
export const HEAD_POLL_MS = SLOT_SECONDS * 1000
// Block age cannot distinguish a missed slot from a stalled node.
export const HEAD_STALE_AFTER_SECONDS = 3 * SLOT_SECONDS
const HEAD_SYNCING_AFTER_SECONDS = 600
const HEAD_AHEAD_OF_CLOCK_SECONDS = 60
// EthSyncingInfo.MaxDistanceForSynced in Nethermind 2.3.0.
const NETHERMIND_SYNCED_DISTANCE = 8

export type HeadFreshness = 'fresh' | 'stale' | 'syncing'

export function headFreshness(ageSeconds: number): HeadFreshness {
  if (
    ageSeconds < -HEAD_AHEAD_OF_CLOCK_SECONDS ||
    ageSeconds > HEAD_SYNCING_AFTER_SECONDS
  )
    return 'syncing'
  return ageSeconds > HEAD_STALE_AFTER_SECONDS ? 'stale' : 'fresh'
}

export type ChainHead = {
  blockNumber: number | null
  age: number
  freshness: HeadFreshness
}

export type ExecutionChainStatus =
  | {
      kind: 'syncing'
      current: number | null
      highest: number | null
      /**
       * Read only when Nethermind reports syncing with its head within
       * NETHERMIND_SYNCED_DISTANCE of the highest block it knows of.
       */
      head: ChainHead | null
    }
  | ({ kind: 'head' } & ChainHead)

async function readHead(port: number, signal: AbortSignal): Promise<ChainHead> {
  const latest = asObject(
    await rpc('eth_getBlockByNumber', ['latest', false], port, signal),
  )
  signal.throwIfAborted()
  const timestamp = parseHexNumber(latest?.timestamp)
  if (timestamp === null) throw new Error('Invalid block')
  const age = Date.now() / 1000 - timestamp
  return {
    blockNumber: parseHexNumber(latest?.number),
    age,
    freshness: headFreshness(age),
  }
}

/** The sync-status probe both health checks call; each call is one reading. */
export async function readExecutionChainStatus(
  port: number,
  signal: AbortSignal,
): Promise<ExecutionChainStatus> {
  const syncing = await rpc('eth_syncing', [], port, signal)
  signal.throwIfAborted()
  if (syncing === false)
    return { kind: 'head', ...(await readHead(port, signal)) }

  const details = asObject(syncing)
  if (!details) throw new Error('Invalid sync status')
  const current = parseHexNumber(details.currentBlock)
  const highest = parseHexNumber(details.highestBlock)
  // Nethermind reports syncing while it knows no block past genesis, while its
  // best known block is more than NETHERMIND_SYNCED_DISTANCE past its head, and
  // while it downloads old bodies and receipts. A syncing answer with a head
  // past genesis and within that distance is the last case: the head is within
  // NETHERMIND_SYNCED_DISTANCE of the highest block Nethermind knows of, and its
  // age decides whether it is current. The head stays at genesis until state
  // sync ends.
  const atHead =
    current !== null &&
    highest !== null &&
    current > 0 &&
    highest - current <= NETHERMIND_SYNCED_DISTANCE
  return {
    kind: 'syncing',
    current,
    highest,
    head: atHead ? await readHead(port, signal) : null,
  }
}

/** The newest block, when Nethermind reports it as its head with at most NETHERMIND_SYNCED_DISTANCE blocks left to catch up on; its age decides freshness. */
export const chainHead = (status: ExecutionChainStatus): ChainHead | null =>
  status.kind === 'head' ? status : status.head

/**
 * What a head that is not fresh shows by the server clock: no block past
 * genesis, a newest block dated ahead of the clock, or an old one. The network
 * rejects blocks from future slots, so a newest block dated more than
 * HEAD_AHEAD_OF_CLOCK_SECONDS ahead means the server clock is behind.
 */
export type StaleHead = 'no-block' | 'ahead-of-clock' | 'old'

export function staleHead(head: ChainHead): StaleHead {
  if (!head.blockNumber) return 'no-block'
  return head.age < 0 ? 'ahead-of-clock' : 'old'
}

export function parseHexNumber(value: unknown): number | null {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) return null
  const n = parseInt(value.slice(2), 16)
  return Number.isSafeInteger(n) ? n : null
}

export function parseHexBigInt(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) return null
  return BigInt(value)
}

// Both count and cut by code point, so a cut never leaves half of a surrogate pair.
export function truncate(text: string, width: number, ellipsis = ''): string {
  const chars = Array.from(text)
  return chars.length > width
    ? chars.slice(0, width - ellipsis.length).join('') + ellipsis
    : text
}

export function pad(text: string, width: number): string {
  const cut = truncate(text, width)
  return cut + ' '.repeat(width - Array.from(cut).length)
}

export function codeFence(lines: readonly string[]): string {
  let longest = 0
  for (const line of lines)
    for (const run of line.match(/`+/g) ?? [])
      longest = Math.max(longest, run.length)
  return '`'.repeat(Math.max(3, longest + 1))
}

/** Rounded log percentages do not establish phase completion. */
export const formatSyncPercent = (percent: number, completed = false) =>
  (completed ? 100 : Math.min(percent, MAX_INCOMPLETE_PERCENT)).toFixed(1)

/** A framer belongs to one output stream. */
export class LineBuffer {
  private partial: Buffer | null = EMPTY_LINE

  push(chunk: Buffer | string): string[] {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const lines: string[] = []
    let start = 0
    while (start < data.length) {
      const newline = data.indexOf(0x0a, start)
      const part = data.subarray(start, newline < 0 ? data.length : newline)
      const prefix = this.partial
      let line: Buffer | null = null
      if (prefix && prefix.length + part.length <= MAX_LINE_BYTES)
        line = prefix.length ? Buffer.concat([prefix, part]) : part

      if (newline < 0) {
        this.partial = line ? Buffer.from(line) : null
        break
      }
      this.partial = EMPTY_LINE
      if (line)
        lines.push(line.toString().replace(ANSI_RE, '').replace(/\r$/, ''))
      start = newline + 1
    }
    return lines
  }
}

export const isHighRam = (ramBytes = totalmem()) => ramBytes >= HIGH_RAM_BYTES
export const isPreferredRam = () => totalmem() >= PREFERRED_RAM_BYTES

type MemoryProfile = 'shared' | 'dedicated'

/** A saved Dedicated Node falls back to Shared Server below 24 GiB. */
export const effectiveMemoryProfile = (
  requested: MemoryProfile,
  ramBytes = totalmem(),
): MemoryProfile => (isHighRam(ramBytes) ? requested : 'shared')

export function computeSyncThreads(cpuCount = availableParallelism()): number {
  const cores = Math.max(1, cpuCount)
  if (cores >= 8) return cores - 2
  if (cores >= 4) return cores - 1
  return cores
}

export function computeMemoryBudget(requested: MemoryProfile) {
  const containerRamBytes = totalmem()
  const profile = effectiveMemoryProfile(requested, containerRamBytes)
  const preferred = containerRamBytes >= PREFERRED_RAM_BYTES
  const roundMiB = (bytes: number) => Math.floor(bytes / MiB) * MiB
  const toHex = (bytes: number) => `0x${roundMiB(bytes).toString(16)}`

  if (profile === 'dedicated') {
    const gcCapBytes = roundMiB(
      Math.min(
        16 * GiB,
        Math.max(
          8 * GiB,
          Math.floor(Math.max(0, containerRamBytes - 8 * GiB) * 0.45),
        ),
      ),
    )
    return {
      profile,
      containerRamBytes,
      dbSharedBlockCacheBytes: preferred ? 2 * GiB : 1 * GiB,
      dbStateRowCacheBytes: preferred ? 512 * MiB : 256 * MiB,
      pruningCacheMb: preferred ? 4000 : 2048,
      pruningDirtyCacheMb: 1536,
      flatBlockCacheBytes: preferred ? 2 * GiB : 1 * GiB,
      flatCompressedNodeBufferBytes: preferred ? 1 * GiB : 512 * MiB,
      flatArenaPageCacheBytes: preferred ? 4 * GiB : 2 * GiB,
      flatMaxInMemorySnapshotBytes: 0,
      blocksPreWarming: 'BlockAndMempool',
      mergeCollectionsPerDecommit: 25,
      txPoolSize: 2048,
      txPoolBlobCacheSize: 256,
      dotnetGcServer: '1',
      dotnetGcDynamicAdaptationMode: '1',
      dotnetGcHardLimitBytes: gcCapBytes,
      dotnetGcHardLimitHex: toHex(gcCapBytes),
      dotnetGcConserveMemory: '2',
      mallocArenaMax: '4',
    }
  }

  const dotnetGcHardLimitBytes = roundMiB(preferred ? 6 * GiB : 4.5 * GiB)
  return {
    profile,
    containerRamBytes,
    dbSharedBlockCacheBytes: preferred ? 512 * MiB : 384 * MiB,
    dbStateRowCacheBytes: 128 * MiB,
    pruningCacheMb: preferred ? 1024 : 640,
    pruningDirtyCacheMb: preferred ? 512 : 384,
    flatBlockCacheBytes: preferred ? 512 * MiB : 384 * MiB,
    flatCompressedNodeBufferBytes: preferred ? 512 * MiB : 256 * MiB,
    flatArenaPageCacheBytes: preferred ? 1 * GiB : 768 * MiB,
    flatMaxInMemorySnapshotBytes: preferred ? 512 * MiB : 384 * MiB,
    blocksPreWarming: 'Block',
    mergeCollectionsPerDecommit: 15,
    txPoolSize: 2048,
    txPoolBlobCacheSize: 128,
    dotnetGcServer: '1',
    dotnetGcDynamicAdaptationMode: '1',
    dotnetGcHardLimitBytes,
    dotnetGcHardLimitHex: toHex(dotnetGcHardLimitBytes),
    dotnetGcConserveMemory: '5',
    mallocArenaMax: '2',
  }
}

type DiskUsage = { total: number; available: number }

export async function localDiskUsage(): Promise<DiskUsage | null> {
  try {
    const stats = await statfs(sdk.volumes.chain.subpath(''))
    return {
      total: stats.blocks * stats.bsize,
      available: stats.bavail * stats.bsize,
    }
  } catch {
    return null
  }
}

export function parseDfBytes(stdout: string): DiskUsage | null {
  const lines = stdout.trim().split('\n')
  if (lines.length < 2) return null
  const fields = lines[lines.length - 1].trim().split(/\s+/)
  if (fields.length < 4) return null
  const total = Number(fields[1])
  const available = Number(fields[3])
  if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0)
    return null
  return { total, available }
}

export const usedPercent = ({ total, available }: DiskUsage) =>
  Math.min(100, Math.max(0, Math.round(((total - available) / total) * 100)))

export function formatStorageSize(bytes: number): string {
  const TiB = 1024 ** 4
  if (bytes >= TiB) return `${(bytes / TiB).toFixed(2)} TiB`
  return `${(bytes / GiB).toFixed(1)} GiB`
}

export function formatDuration(ms: number): string {
  const totalMins = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
  }
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  return `${mins}m`
}

export function formatAgeShort(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  return formatDuration(s * 1000)
}

// The label starts on a non-space: adjacent whitespace quantifiers backtrack polynomially.
const SNAP_PROGRESS_RE =
  /\|\s*Snap\s+(\S[^:]*):\s*(?:\d+\s*)?\(\s*([\d.]+)\s*%\s*\)/i
const HEALING_PROGRESS_RE =
  /\|\s*(State Sync\s*\(Phase \d+ of \d+, healing\))\s+[\d.,]+\s*MB\s+branch(?:es:)?\s+([\d.]+)\s*%/i
const PHASE_PROGRESS_RE =
  /\|\s*(Old Headers|Old Bodies|Old Receipts|Old Block Access Lists)\s*([\d,]+)\s*\/\s*([\d,]+)\s*\(\s*([\d.]+)\s*%\s*\)/i
// Matched only on a "Changing sync" line; every quantifier here is followed by a different character class.
const CHANGING_SYNC_RE =
  /at pivot:\s*(\d+)\s*\|\s*header:\s*(\d+)\s*\|\s*target:\s*(\d+)/i
const CLEARING_DB_RE =
  /Clearing database|Flat snap sync cannot resume a previous run/i
const CLEARED_DB_RE = /Cleared database in/i
const PROCESSED_BLOCK_RE = /\|\s*Processed\s+(\d+)\s*\|\s*([\d.]+)\s*ms/i
const PHASE_ORDER = [
  'snap',
  'old bodies',
  'old receipts',
  'old block access lists',
  'old headers',
]

type PhaseProgress = {
  label: string
  percent: number
  currentItems?: string
  totalItems?: string
  completed?: boolean
  noEta?: true
}

type PhaseSample = PhaseProgress & {
  updatedAt: number
  firstPercent: number
  firstAt: number
}

export class SyncProgressTracker {
  private readonly phases = new Map<string, PhaseSample>()
  private clearingDbSince: number | null = null
  private pivot: number | null = null
  private header: number | null = null
  private target: number | null = null
  private lastBlockMs: number | null = null
  private lastBlockAt: number | null = null

  feed(lines: readonly string[]): void {
    const now = Date.now()
    for (const line of lines) this.parseLine(line, now)
  }

  private parseLine(line: string, now: number): void {
    const processed = PROCESSED_BLOCK_RE.exec(line)
    if (processed) {
      const ms = Number(processed[2])
      if (Number.isFinite(ms)) {
        this.lastBlockMs = ms
        this.lastBlockAt = now
      }
      return
    }

    if (CLEARING_DB_RE.test(line)) {
      if (this.clearingDbSince === null) this.clearingDbSince = now
      this.phases.delete('snap')
      return
    }

    if (CLEARED_DB_RE.test(line)) {
      this.clearingDbSince = null
      return
    }

    const snap = SNAP_PROGRESS_RE.exec(line)
    if (snap) {
      const detail = snap[1]
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/ left$/i, '')
        .replace(/\(Phase (\d+) of (\d+)\)/i, '($1/$2)')
      this.updatePhase(
        'snap',
        { label: `Snap ${detail}`, percent: Number(snap[2]) },
        now,
      )
      return
    }

    const healing = HEALING_PROGRESS_RE.exec(line)
    if (healing) {
      this.updatePhase(
        'snap',
        {
          label: healing[1]
            .replace(/\s+/g, ' ')
            .replace(/\(Phase (\d+) of (\d+), /i, '($1/$2, '),
          percent: Number(healing[2]),
          // Nethermind's branch progress cannot be extrapolated.
          noEta: true,
        },
        now,
      )
      return
    }

    const phase = PHASE_PROGRESS_RE.exec(line)
    if (phase) {
      const [, label, currentItems, totalItems, percent] = phase
      const current = Number(currentItems.replaceAll(',', ''))
      const total = Number(totalItems.replaceAll(',', ''))
      this.updatePhase(
        label.toLowerCase(),
        {
          label,
          percent: Number(percent),
          currentItems,
          totalItems,
          completed: total > 0 && current >= total,
        },
        now,
      )
      return
    }

    const changing = line.includes('Changing sync')
      ? CHANGING_SYNC_RE.exec(line)
      : null
    if (changing) {
      this.pivot = Number(changing[1])
      this.header = Number(changing[2])
      this.target = Number(changing[3])
    }
  }

  private updatePhase(key: string, progress: PhaseProgress, now: number): void {
    if (!Number.isFinite(progress.percent)) return
    if (key === 'snap' || key === 'old bodies' || key === 'old receipts')
      this.clearingDbSince = null
    const percent = Math.min(100, Math.max(0, progress.percent))
    const prev = this.phases.get(key)
    const resetBaseline =
      !prev || prev.label !== progress.label || percent < prev.percent
    this.phases.set(key, {
      ...progress,
      percent,
      updatedAt: now,
      firstPercent: resetBaseline ? percent : prev.firstPercent,
      firstAt: resetBaseline ? now : prev.firstAt,
    })
  }

  clear(): void {
    this.phases.clear()
    this.clearingDbSince = null
  }

  snapshot(maxAgeMs = 120_000) {
    const now = Date.now()
    const active: Array<{
      key: string
      label: string
      percent: number
      currentItems?: string
      totalItems?: string
      completed?: boolean
      etaMs: number | null
    }> = []
    for (const [key, entry] of this.phases) {
      if (now - entry.updatedAt > maxAgeMs) {
        this.phases.delete(key)
        continue
      }
      const elapsedMs = now - entry.firstAt
      const deltaPct = entry.percent - entry.firstPercent
      let etaMs: number | null = null
      if (
        !entry.noEta &&
        elapsedMs >= 120_000 &&
        deltaPct >= 0.3 &&
        entry.percent < MAX_INCOMPLETE_PERCENT
      ) {
        const est = ((100 - entry.percent) / deltaPct) * elapsedMs
        if (Number.isFinite(est) && est > 0 && est < 14 * 86_400_000)
          etaMs = est
      }
      active.push({
        key,
        label: entry.label,
        percent: entry.percent,
        currentItems: entry.currentItems,
        totalItems: entry.totalItems,
        completed: entry.completed,
        etaMs,
      })
    }
    const order = (k: string) =>
      PHASE_ORDER.includes(k) ? PHASE_ORDER.indexOf(k) : PHASE_ORDER.length
    active.sort((a, b) => order(a.key) - order(b.key))
    const freshBlock =
      this.lastBlockAt !== null && now - this.lastBlockAt <= 120_000
    return {
      phases: active,
      clearingDbSince: this.clearingDbSince,
      pivot: this.pivot,
      header: this.header,
      target: this.target,
      lastBlockMs: freshBlock ? this.lastBlockMs : null,
    }
  }
}
