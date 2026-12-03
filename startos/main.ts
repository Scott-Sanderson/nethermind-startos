import { sdk } from './sdk'
import { i18n } from './i18n'
import { storeJson } from './fileModels/store.json'
import {
  DISK_CRITICAL_FREE_BYTES,
  DISK_PRUNING_FREE_BYTES,
  ENGINE_API_PORT,
  LOCAL_STORAGE_ID,
  PEER_HOST_ID,
  WALLET_RPC_PORT,
  LogIssue,
  LogMonitor,
  PersistedDiagnostics,
  SyncProgressTracker,
  asObject,
  computeMemoryBudget,
  formatAgeShort,
  formatDuration,
  formatStorageSize,
  localDiskUsage,
  parseDfBytes,
  storageReady,
} from './utils'
import {
  RESOURCE_THRESHOLDS,
  SystemResourceSampler,
  ThermalController,
  buildHostProcSampleCommand,
  buildThrottleShellCommand,
  computeSyncThreads,
  formatTempSummary,
  parseRawHostProcBundle,
  readOnlineCpus,
  readThermalSensors,
} from './systemMonitor'
import { SessionStatsTracker } from './explorer'

async function rpc(
  method: string,
  params: unknown[] = [],
  port = WALLET_RPC_PORT,
): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error('RPC unavailable')
  const body = (await response.json()) as { result?: unknown; error?: unknown }
  if (body.error || body.result === undefined) throw new Error('RPC error')
  return body.result
}

function parseHexInt(value: unknown): number | null {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) return null
  const parsed = parseInt(value.slice(2), 16)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function formatLogIssue(issue: LogIssue): string {
  switch (issue.kind) {
    case 'oom':
      return i18n(
        'Server out of memory detected. Stop other heavy services, choose a lower Memory profile, or lower Maximum execution peers in Settings.',
      )
    case 'oom-heap':
      return i18n(
        'Nethermind reached its Memory profile heap limit while server RAM is still available. Choose a higher Memory profile in Settings.',
      )
    case 'storage-error':
      return i18n(
        'Storage or database error detected. Check Disk Space and drive health before restarting.',
      )
    case 'jwt-auth':
      return i18n(
        'Consensus client authentication (JWT) failed. Restart your consensus client (e.g. Nimbus).',
      )
    case 'clock-skew':
      return i18n(
        'System clock mismatch detected. Check your server time and network settings.',
      )
    case 'consensus-silent':
      return i18n(
        'No updates from your consensus client (e.g. Nimbus). Check that it is running and connected.',
      )
    case 'snap-restarted':
      return i18n(
        'Snap sync restarted from scratch after an earlier stop. Avoid restarting Nethermind until sync completes.',
      )
    case 'recovered-restart':
      return i18n(
        'Nethermind restarted after an earlier error and is running normally. Check System & Log Summary if this repeats.',
      )
    case 'error-burst':
      return i18n('${count} error(s) in the last 15m — latest: ${snippet}', {
        count: String(issue.count),
        snippet: issue.snippet,
      })
  }
}

function logIssueSteps(kind: LogIssue['kind']): string[] {
  switch (kind) {
    case 'oom':
      return [
        'Check the System Resources health check for available RAM.',
        'Switch to Minimal RAM or Shared Server in Actions → Configuration → Settings.',
        'Lower Maximum execution peers in Actions → Configuration → Settings.',
        'Stop other memory-heavy services while Nethermind is syncing.',
      ]
    case 'oom-heap':
      return [
        'Check the System Resources health check to confirm free server RAM.',
        'Switch to a higher Memory profile (e.g. Shared Server or Dedicated Node) in Actions → Configuration → Settings.',
        'Run Actions → Maintenance → System & Log Summary if this persists on Dedicated Node.',
      ]
    case 'storage-error':
      return [
        'Check the Disk Space health check and verify your drive has free space.',
        'Verify your selected storage drive or shared volume is healthy and mounted read/write.',
        'Run Actions → Maintenance → System & Log Summary to copy details for troubleshooting.',
      ]
    case 'jwt-auth':
      return [
        'Restart your consensus client (e.g. Nimbus) so it reloads Nethermind’s JWT secret.',
        'If this occurred after restoring a backup, restart Nethermind first, then restart your consensus client.',
      ]
    case 'clock-skew':
      return [
        'Verify your StartOS server clock is synchronized via NTP.',
        'Check that your router or firewall allows outbound NTP (UDP port 123).',
      ]
    default:
      return [
        'Run Actions → Maintenance → System & Log Summary to inspect recent error lines.',
        'Check Temperature, System Resources, and Disk Space health checks for related warnings.',
      ]
  }
}

/**
 * Reactive health-check trigger for Peer Network: wakes immediately when
 * `execution-peers` bindings/addresses or the service's outbound gateway
 * change (via `.onChange()`, so it never restarts Nethermind), with a
 * fallback polling interval for `admin_nodeInfo` changes.
 */
function peerNetworkTrigger(
  effects: Parameters<typeof sdk.getOutboundGateway>[0],
) {
  return async function* (getInput: () => { lastResult?: string }) {
    let done = false
    let pending = false
    let wake: (() => void) | null = null

    const notify = () => {
      if (wake) {
        const resolve = wake
        wake = null
        resolve()
      } else {
        pending = true
      }
    }

    sdk.getOutboundGateway(effects).onChange(() => {
      if (done) return { cancel: true }
      notify()
      return { cancel: false }
    })
    sdk.host.getOwn(effects, PEER_HOST_ID).onChange(() => {
      if (done) return { cancel: true }
      notify()
      return { cancel: false }
    })

    const intervals: Record<string, number> = {
      starting: 5_000,
      loading: 5_000,
      failure: 10_000,
    }

    try {
      while (true) {
        if (pending) {
          pending = false
        } else {
          const { lastResult } = getInput()
          const ms = lastResult
            ? (intervals[lastResult] ?? 30_000)
            : intervals.starting
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              wake = null
              resolve()
            }, ms)
            wake = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
        yield
      }
    } finally {
      done = true
    }
  }
}

/**
 * Reactive health-check trigger for Temperature & Thermal Protection: wakes
 * immediately when the user changes `thermalProtection` in Settings (so mode
 * changes apply live without restarting Nethermind), and otherwise polls every
 * 15s (10s when warm/throttled).
 */
function thermalTrigger(effects: Parameters<typeof sdk.getOutboundGateway>[0]) {
  return async function* (getInput: () => { lastResult?: string }) {
    let done = false
    let pending = false
    let wake: (() => void) | null = null

    const notify = () => {
      if (wake) {
        const resolve = wake
        wake = null
        resolve()
      } else {
        pending = true
      }
    }

    storeJson
      .read((s) => s.thermalProtection)
      .onChange(effects, () => {
        if (done) return { cancel: true }
        notify()
        return { cancel: false }
      })

    const intervals: Record<string, number> = {
      starting: 5_000,
      loading: 10_000,
      failure: 10_000,
      disabled: 120_000,
    }

    try {
      while (true) {
        if (pending) {
          pending = false
        } else {
          const { lastResult } = getInput()
          const ms = lastResult
            ? (intervals[lastResult] ?? 15_000)
            : intervals.starting
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              wake = null
              resolve()
            }, ms)
            wake = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
        yield
      }
    } finally {
      done = true
    }
  }
}

export const main = sdk.setupMain(async ({ effects }) =>
  sdk.Daemons.dynamic(effects, async ({ effects }) => {
    // Watch only startup-relevant fields so changing thermalProtection or
    // recording fullySynced never interrupts a running sync.
    const config = await storeJson
      .read((s) => ({
        storage: s.storage,
        memoryProfile: s.memoryProfile,
        history: s.history,
        executionPort: s.executionPort,
        executionPeers: s.executionPeers,
      }))
      .const(effects)
    const grants = await sdk.getSharedVolumes(effects).const()
    if (
      !config?.storage ||
      !config.memoryProfile ||
      !storageReady(config.storage, grants)
    )
      return sdk.Daemons.of(effects)

    const budget = computeMemoryBudget(config.memoryProfile)
    const syncThreads = computeSyncThreads()
    console.info(
      `Nethermind resource budget (${budget.profile}): container RAM ${formatStorageSize(budget.containerRamBytes)}, Db.SharedBlockCache ${formatStorageSize(budget.dbSharedBlockCacheBytes)}, Db.StateRowCache ${formatStorageSize(budget.dbStateRowCacheBytes)}, Pruning.CacheMb ${budget.pruningCacheMb} MB, Pruning.DirtyCacheMb ${budget.pruningDirtyCacheMb} MB, FlatDb.BlockCache ${formatStorageSize(budget.flatBlockCacheBytes)}, FlatDb.CompressedNodeBuffer ${formatStorageSize(budget.flatCompressedNodeBufferBytes)}, FlatDb.ArenaPageCache ${formatStorageSize(budget.flatArenaPageCacheBytes)}, Blocks.PreWarming=${budget.blocksPreWarming}, Merge.CollectionsPerDecommit=${budget.mergeCollectionsPerDecommit}, TxPool.Size=${budget.txPoolSize}, TxPool.BlobCacheSize=${budget.txPoolBlobCacheSize}, DOTNET_gcServer=${budget.dotnetGcServer}, DATAS=${budget.dotnetGcDynamicAdaptationMode}, DOTNET_GCHeapHardLimit ${formatStorageSize(budget.dotnetGcHardLimitBytes)} (${budget.dotnetGcHardLimitHex}), ConserveMemory=${budget.dotnetGcConserveMemory}, MALLOC_ARENA_MAX=${budget.mallocArenaMax}, Sync.MaxProcessingThreads ${syncThreads}`,
    )

    const adminPort = config.executionPort === 8546 ? 8547 : 8546
    const base = sdk.Mounts.of().mountVolume({
      volumeId: 'engine-auth',
      subpath: null,
      mountpoint: '/run/engine-auth',
      readonly: true,
    })
    const mounts =
      config.storage === LOCAL_STORAGE_ID
        ? base.mountVolume({
            volumeId: 'chain',
            subpath: null,
            mountpoint: '/chain',
            readonly: false,
          })
        : base.mountSharedVolume({
            id: config.storage,
            subpath: null,
            mountpoint: '/chain',
            readonly: false,
          })
    const execution = sdk.SubContainer.of(
      effects,
      { imageId: 'nethermind' },
      mounts,
      'nethermind',
    )
    const syncProgress = new SyncProgressTracker()
    const sessionStats = new SessionStatsTracker()
    const thermalController = new ThermalController()
    const resourceSampler = new SystemResourceSampler()
    let latestThrottleDiag: PersistedDiagnostics['throttle'] | undefined
    let latestHostMemoryDiag: PersistedDiagnostics['hostMemory'] | undefined
    let fullySynced =
      (await storeJson.read((s) => s.fullySynced).once()) ?? false
    let sawSyncing = false
    let syncConsecutiveErrors = 0
    let peersConsecutiveErrors = 0
    let lastDiskUsage: { total: number; available: number } | null = null
    let lastDiskCriticalNotifyAt = 0
    let lastDiskLowNotifyAt = 0
    let lastMemCriticalNotifyAt = 0
    let lastHostMemAvailableBytes: number | null = null
    let lastLogStatus: string = 'clean'

    const logMonitor = new LogMonitor(
      (issue) => {
        const msg = formatLogIssue(issue)
        const steps = logIssueSteps(issue.kind)
        void sdk.notification
          .create(effects, {
            level: issue.severity === 'critical' ? 'error' : 'warning',
            title: i18n('Nethermind Log Alert'),
            message: msg,
            data: [
              `## Nethermind Log Alert`,
              '',
              msg,
              '',
              '### Recommended steps',
              ...steps.map((s) => `- ${s}`),
              '',
              '### Latest matching log line',
              '```',
              issue.snippet,
              '```',
            ].join('\n'),
          })
          .catch(() => {})
      },
      () =>
        lastHostMemAvailableBytes !== null &&
        lastHostMemAvailableBytes < RESOURCE_THRESHOLDS.lowMemAvailableBytes,
    )
    void logMonitor.persistDiagnostics(undefined, true)
    void sessionStats.persist(true)

    const history =
      config.history === 'rolling'
        ? ['--History.Pruning=Rolling']
        : config.history === 'post-merge'
          ? [
              '--Sync.AncientBodiesBarrier=15537394',
              '--Sync.AncientReceiptsBarrier=15537394',
              '--History.Pruning=UseAncientBarriers',
            ]
          : [
              '--Sync.AncientBodiesBarrier=0',
              '--Sync.AncientReceiptsBarrier=0',
              '--History.Pruning=Disabled',
            ]

    return sdk.Daemons.of(effects)
      .addOneshot('prepare-execution', {
        subcontainer: execution,
        exec: {
          command: [
            'sh',
            '-c',
            'test ! -L /chain/nethermind && mkdir -p /chain/nethermind',
          ],
          user: 'root',
        },
        requires: [],
      })
      .addDaemon('nethermind', {
        subcontainer: execution,
        exec: {
          command: [
            '/nethermind/nethermind',
            '--config=mainnet',
            '--data-dir=/chain/nethermind',
            `--Db.SharedBlockCacheSize=${budget.dbSharedBlockCacheBytes}`,
            `--Db.StateDbRowCacheSize=${budget.dbStateRowCacheBytes}`,
            `--Pruning.CacheMb=${budget.pruningCacheMb}`,
            `--Pruning.DirtyCacheMb=${budget.pruningDirtyCacheMb}`,
            `--FlatDb.BlockCacheSizeBudget=${budget.flatBlockCacheBytes}`,
            `--FlatDb.CompressedNodeRecordBufferMemoryBudget=${budget.flatCompressedNodeBufferBytes}`,
            `--FlatDb.PersistedSnapshotArenaPageCacheBytes=${budget.flatArenaPageCacheBytes}`,
            ...(budget.flatMaxInMemorySnapshotBytes > 0
              ? [
                  `--FlatDb.MaxInMemorySnapshotBytes=${budget.flatMaxInMemorySnapshotBytes}`,
                ]
              : []),
            `--Blocks.PreWarming=${budget.blocksPreWarming}`,
            `--Merge.CollectionsPerDecommit=${budget.mergeCollectionsPerDecommit}`,
            `--TxPool.Size=${budget.txPoolSize}`,
            `--TxPool.BlobCacheSize=${budget.txPoolBlobCacheSize}`,
            `--Sync.MaxProcessingThreads=${syncThreads}`,
            `--Network.P2PPort=${config.executionPort}`,
            `--Network.DiscoveryPort=${config.executionPort}`,
            `--Network.MaxActivePeers=${config.executionPeers}`,
            '--JsonRpc.Enabled=true',
            '--JsonRpc.Host=0.0.0.0',
            `--JsonRpc.Port=${WALLET_RPC_PORT}`,
            '--JsonRpc.EnabledModules=Eth,Net,Web3',
            `--JsonRpc.AdditionalRpcUrls=http://127.0.0.1:${adminPort}|http|admin;txpool`,
            '--JsonRpc.EngineHost=0.0.0.0',
            `--JsonRpc.EnginePort=${ENGINE_API_PORT}`,
            '--JsonRpc.JwtSecretFile=/run/engine-auth/jwt.hex',
            ...history,
          ],
          env: {
            DOTNET_gcServer: budget.dotnetGcServer,
            DOTNET_GCDynamicAdaptationMode:
              budget.dotnetGcDynamicAdaptationMode,
            DOTNET_GCHeapHardLimit: budget.dotnetGcHardLimitHex,
            DOTNET_GCConserveMemory: budget.dotnetGcConserveMemory,
            MALLOC_ARENA_MAX: budget.mallocArenaMax,
          },
          onStdout: (chunk) => {
            process.stdout.write(chunk)
            syncProgress.feed(chunk)
            logMonitor.feed(chunk)
            sessionStats.feed(chunk)
            void sessionStats.persist()
          },
          onStderr: (chunk) => {
            process.stderr.write(chunk)
            syncProgress.feed(chunk)
            logMonitor.feed(chunk)
            sessionStats.feed(chunk)
          },
          // Give RocksDB time to flush memtables cleanly on stop/restart.
          sigtermTimeout: 120_000,
        },
        ready: {
          display: i18n('Execution RPC'),
          gracePeriod: 120_000,
          fn: () =>
            sdk.healthCheck.checkPortListening(effects, ENGINE_API_PORT, {
              successMessage: i18n('Execution engine is ready'),
              errorMessage: i18n('Waiting for the execution engine'),
            }),
        },
        requires: ['prepare-execution'],
      })
      .addHealthCheck('execution-sync', {
        ready: {
          display: i18n('Execution Sync'),
          trigger: sdk.trigger.statusTrigger(30_000, {
            starting: 5_000,
            loading: 10_000,
            failure: 10_000,
          }),
          fn: async () => {
            try {
              const syncing = await rpc('eth_syncing')
              syncConsecutiveErrors = 0
              const snap = syncProgress.snapshot()
              const throttleSuffix =
                thermalController.currentLevel > 0
                  ? ` • ${i18n('thermally throttled')}`
                  : ''

              if (syncing !== false) {
                sawSyncing = true
                const details = asObject(syncing)
                if (!details) throw new Error('Invalid sync status')
                const current = parseHexInt(details.currentBlock)
                const highest = parseHexInt(details.highestBlock)
                const target = highest && highest > 0 ? highest : snap.target

                if (snap.phases.length > 0) {
                  const parts = snap.phases.map((p) => {
                    const pct = `${p.percent.toFixed(1)}%`
                    if (p.etaMs)
                      return `${p.label}: ${pct} (~${formatDuration(p.etaMs)} left)`
                    if (p.currentItems && p.totalItems)
                      return `${p.label}: ${pct} (${p.currentItems}/${p.totalItems})`
                    return `${p.label}: ${pct}`
                  })
                  if (
                    current !== null &&
                    current > 0 &&
                    highest &&
                    highest > 0
                  ) {
                    parts.push(
                      `Block ${current.toLocaleString('en-US')} / ${highest.toLocaleString('en-US')}`,
                    )
                  } else if (target) {
                    parts.push(`Target block ${target.toLocaleString('en-US')}`)
                  }
                  return {
                    result: 'loading',
                    message: parts.join(' • ') + throttleSuffix,
                  }
                }

                if (snap.clearingDbSince !== null) {
                  const elapsed = formatDuration(
                    Date.now() - snap.clearingDbSince,
                  )
                  const blockCtx = target
                    ? ` • Target block ${target.toLocaleString('en-US')}`
                    : ''
                  return {
                    result: 'loading',
                    message:
                      i18n(
                        'Preparing Snap Sync: clearing previous state DB (${elapsed})',
                        { elapsed },
                      ) +
                      blockCtx +
                      throttleSuffix,
                  }
                }

                if (current === 0 && highest === 0)
                  return {
                    result: 'loading',
                    waiting: true,
                    message: i18n('Execution is ready; waiting for consensus'),
                  }

                if (
                  current !== null &&
                  highest !== null &&
                  current > 0 &&
                  highest > 0
                ) {
                  const pct = Math.min(100, (current / highest) * 100).toFixed(
                    1,
                  )
                  return {
                    result: 'loading',
                    message:
                      i18n(
                        'Syncing blocks: ${current} / ${highest} (${percentage}%)',
                        {
                          current: current.toLocaleString('en-US'),
                          highest: highest.toLocaleString('en-US'),
                          percentage: pct,
                        },
                      ) + throttleSuffix,
                  }
                }

                if (snap.header && snap.target) {
                  const headerStr = snap.header.toLocaleString('en-US')
                  const targetStr = snap.target.toLocaleString('en-US')
                  return {
                    result: 'loading',
                    message:
                      (snap.pivot
                        ? i18n(
                            'Syncing state nodes (pivot ${pivot}) • Header ${header} / ${target}',
                            {
                              pivot: snap.pivot.toLocaleString('en-US'),
                              header: headerStr,
                              target: targetStr,
                            },
                          )
                        : i18n(
                            'Syncing state nodes • Header ${header} / ${target}',
                            { header: headerStr, target: targetStr },
                          )) + throttleSuffix,
                  }
                }

                if (target) {
                  return {
                    result: 'loading',
                    message:
                      i18n('Syncing state (target block ${highest})', {
                        highest: target.toLocaleString('en-US'),
                      }) + throttleSuffix,
                  }
                }
                return {
                  result: 'loading',
                  message: i18n('Execution is syncing') + throttleSuffix,
                }
              }

              const latest = asObject(
                await rpc('eth_getBlockByNumber', ['latest', false]),
              )
              const timestamp = parseHexInt(latest?.timestamp)
              const blockNumber = parseHexInt(latest?.number)
              if (timestamp === null) throw new Error('Invalid block')
              const age = Date.now() / 1000 - timestamp
              if (age < -60 || age > 600) {
                sawSyncing = true
                return {
                  result: 'loading',
                  waiting: true,
                  message:
                    blockNumber && blockNumber > 0 && age > 600
                      ? i18n(
                          'At block ${block} (${age} behind); waiting for consensus',
                          {
                            block: blockNumber.toLocaleString('en-US'),
                            age: formatAgeShort(age),
                          },
                        )
                      : i18n('Execution is ready; waiting for consensus'),
                }
              }

              syncProgress.clear()
              if (!fullySynced) {
                fullySynced = true
                if (sawSyncing) {
                  void sdk.notification
                    .create(effects, {
                      level: 'success',
                      title: i18n('Execution Sync Complete'),
                      message: blockNumber
                        ? i18n(
                            'Nethermind has finished syncing Ethereum Mainnet at block ${block}.',
                            { block: blockNumber.toLocaleString('en-US') },
                          )
                        : i18n(
                            'Nethermind has finished syncing Ethereum Mainnet.',
                          ),
                    })
                    .catch(() => {})
                }
                await storeJson
                  .merge(
                    effects,
                    { fullySynced: true },
                    { allowWriteAfterConst: true },
                  )
                  .catch(() => {})
              }

              if (blockNumber) {
                const ageStr = formatAgeShort(age)
                const timingStr =
                  snap.lastBlockMs !== null
                    ? `${Math.round(snap.lastBlockMs)} ms/block`
                    : null
                return {
                  result: 'success',
                  message: timingStr
                    ? i18n(
                        'Synced at block ${block} (head ${age} ago • ${timing})',
                        {
                          block: blockNumber.toLocaleString('en-US'),
                          age: ageStr,
                          timing: timingStr,
                        },
                      )
                    : i18n('Synced at block ${block} (head ${age} ago)', {
                        block: blockNumber.toLocaleString('en-US'),
                        age: ageStr,
                      }),
                }
              }
              return {
                result: 'success',
                message: i18n('Execution is synced'),
              }
            } catch {
              syncConsecutiveErrors++
              if (syncConsecutiveErrors < 2) {
                return {
                  result: 'loading',
                  message: i18n('Execution RPC is busy; retrying…'),
                }
              }
              return {
                result: 'failure',
                message: i18n('Execution RPC is unavailable'),
              }
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('peer-ports', {
        ready: {
          display: i18n('Peer Network'),
          trigger: peerNetworkTrigger(effects),
          fn: async () => {
            const peerInfo = await sdk.host
              .getOwn(effects, PEER_HOST_ID, (host) => {
                const binding = host?.bindings[config.executionPort]
                if (!binding) return null
                const enabledPublicIps = binding.addresses.effective
                  .filter((a) => a.public && a.metadata.kind === 'ipv4')
                  .map((a) => a.hostname)
                return {
                  assignedPort: binding.net.assignedPort ?? null,
                  enabledPublicIps: [...new Set(enabledPublicIps)],
                }
              })
              .once()

            if (!peerInfo || peerInfo.assignedPort === null)
              return {
                result: 'loading',
                waiting: true,
                message: i18n('Waiting for peer port assignments'),
              }

            if (peerInfo.assignedPort !== config.executionPort)
              return {
                result: 'failure',
                message: i18n(
                  'Peer port was reassigned to ${assigned} (configured ${configured}). Set the external port on Execution Peers to match.',
                  {
                    assigned: String(peerInfo.assignedPort),
                    configured: String(config.executionPort),
                  },
                ),
              }

            if (peerInfo.enabledPublicIps.length === 0)
              return {
                result: 'success',
                message: i18n(
                  'Outbound only on port ${port}. Enable a public IP on Execution Peers for inbound peers.',
                  { port: String(config.executionPort) },
                ),
              }

            // Compare enabled inbound gateways against the service's outbound
            // gateway using .once() reads so switching between StartTunnel and
            // local WAN never forces intermediate restarts.
            const gw = await sdk.host.getAddressGateways(
              effects,
              PEER_HOST_ID,
              peerInfo.enabledPublicIps,
            )
            const matchingOutbound = gw.addresses.filter(
              (entry) => entry.gateway === gw.outbound,
            )

            if (matchingOutbound.length === 0)
              return {
                result: 'loading',
                waiting: true,
                message: i18n(
                  'Inbound Execution Peers gateway does not match Outbound Gateway. Finish switching both to the same gateway.',
                ),
              }

            try {
              const nodeInfo = asObject(
                await rpc('admin_nodeInfo', [], adminPort),
              )
              const advertisedIp =
                typeof nodeInfo?.ip === 'string' && nodeInfo.ip.length > 0
                  ? nodeInfo.ip
                  : null
              if (
                advertisedIp &&
                !matchingOutbound.some(
                  (entry) => entry.address === advertisedIp,
                )
              ) {
                return {
                  result: 'loading',
                  message: i18n(
                    'Advertising ${advertised} instead of ${expected}. Restart Nethermind to apply the new gateway.',
                    {
                      advertised: advertisedIp,
                      expected: matchingOutbound[0].address,
                    },
                  ),
                }
              }
            } catch {
              // Fall through if admin_nodeInfo is temporarily unavailable.
            }

            const activeIp = matchingOutbound[0].address
            const otherCount = peerInfo.enabledPublicIps.filter(
              (ip) => ip !== activeIp,
            ).length
            return {
              result: 'success',
              message: otherCount
                ? i18n(
                    'Inbound and outbound ready on ${ip}:${port}; ${count} other public address(es) enabled',
                    {
                      ip: activeIp,
                      port: String(config.executionPort),
                      count: String(otherCount),
                    },
                  )
                : i18n('Inbound and outbound ready on ${ip}:${port}', {
                    ip: activeIp,
                    port: String(config.executionPort),
                  }),
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('peers', {
        ready: {
          display: i18n('Peers'),
          trigger: sdk.trigger.statusTrigger(30_000, {
            starting: 5_000,
            loading: 10_000,
            failure: 10_000,
          }),
          fn: async () => {
            try {
              const peers = await rpc('admin_peers', [true], adminPort)
              if (!Array.isArray(peers)) throw new Error('Invalid peer list')
              peersConsecutiveErrors = 0
              let inbound = 0
              let outbound = 0
              for (const peer of peers) {
                const network = asObject(asObject(peer)?.network)
                if (typeof network?.inbound !== 'boolean')
                  throw new Error('Invalid peer direction')
                if (network.inbound) inbound++
                else outbound++
              }
              const total = inbound + outbound
              if (total === 0) {
                return {
                  result: 'loading',
                  message: i18n('0 / ${max} peers — searching for peers', {
                    max: String(config.executionPeers),
                  }),
                }
              }
              if (total < 5) {
                return {
                  result: 'success',
                  message: i18n(
                    '${total} / ${max} (inbound: ${inbound}, outbound: ${outbound} — low peer count)',
                    {
                      total: String(total),
                      max: String(config.executionPeers),
                      inbound: String(inbound),
                      outbound: String(outbound),
                    },
                  ),
                }
              }
              return {
                result: 'success',
                message: i18n(
                  '${total} / ${max} (inbound: ${inbound}, outbound: ${outbound})',
                  {
                    total: String(total),
                    max: String(config.executionPeers),
                    inbound: String(inbound),
                    outbound: String(outbound),
                  },
                ),
              }
            } catch {
              peersConsecutiveErrors++
              if (peersConsecutiveErrors < 2) {
                return {
                  result: 'loading',
                  message: i18n(
                    'Peer counts temporarily unavailable; retrying…',
                  ),
                }
              }
              return {
                result: 'failure',
                message: i18n('Peer counts are unavailable'),
              }
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('thermals', {
        ready: {
          display: i18n('Temperature'),
          trigger: thermalTrigger(effects),
          fn: async () => {
            const [mode, reading, onlineCpus] = await Promise.all([
              storeJson
                .read((s) => s.thermalProtection)
                .once()
                .then((m) => m ?? 'auto'),
              readThermalSensors(),
              readOnlineCpus(),
            ])

            const assessment = thermalController.evaluate(
              reading,
              mode,
              onlineCpus,
            )

            latestThrottleDiag = {
              mode: assessment.mode,
              level: assessment.level,
              cpuList: assessment.plan.cpuList,
              allowedCores: assessment.plan.allowedCores,
              totalCores: assessment.plan.totalCores,
              critical: assessment.critical,
            }

            if (assessment.needsApply) {
              const res = await execution
                .exec(buildThrottleShellCommand(assessment.plan), {
                  user: 'root',
                  timeout: 10_000,
                })
                .catch(() => null)
              if (res && res.exitCode === 0) {
                thermalController.markApplied(assessment.level)
                if (assessment.levelChanged) {
                  const tempDesc =
                    formatTempSummary(reading) ?? 'no sensor reading'
                  const ioDesc =
                    assessment.plan.ioClass === 3
                      ? 'ionice idle'
                      : `ionice be:${assessment.plan.ioPriority ?? 4}`
                  console.warn(
                    `Nethermind thermal throttle level -> ${assessment.level} (${assessment.plan.allowedCores}/${assessment.plan.totalCores} cores [${assessment.plan.cpuList}], ${ioDesc}, mode=${mode}, ${tempDesc})`,
                  )
                  void logMonitor.persistDiagnostics(
                    latestThrottleDiag,
                    true,
                    latestHostMemoryDiag,
                  )
                }
              }
            }

            const tempSummary = formatTempSummary(reading)
            if (!tempSummary) {
              if (mode === 'quiet') {
                return {
                  result: 'success',
                  message: i18n(
                    'Sensors unavailable • Low Heat mode active (${allowed}/${total} cores)',
                    {
                      allowed: String(assessment.plan.allowedCores),
                      total: String(assessment.plan.totalCores),
                    },
                  ),
                }
              }
              return {
                result: 'disabled',
                message: i18n(
                  'Temperature sensors unavailable on this hardware',
                ),
              }
            }

            if (assessment.shouldNotifyCritical) {
              const notifyMsg =
                mode === 'off'
                  ? i18n(
                      'Server overheating (${temps}). Enable Automatic thermal protection in Settings or improve cooling.',
                      { temps: tempSummary },
                    )
                  : i18n(
                      'Server overheating (${temps}). Nethermind is heavily throttled (${allowed}/${total} cores, idle I/O). Check airflow and cooling.',
                      {
                        temps: tempSummary,
                        allowed: String(assessment.plan.allowedCores),
                        total: String(assessment.plan.totalCores),
                      },
                    )
              void sdk.notification
                .create(effects, {
                  level: 'error',
                  title: i18n('Server Overheating'),
                  message: notifyMsg,
                  data: [
                    '## Server Overheating Detected',
                    '',
                    notifyMsg,
                    '',
                    '### Recommended steps',
                    '- Ensure the server has clear airflow, unobstructed vents, and working fans.',
                    '- Keep **Thermal protection** set to **Automatic** or **Low Heat / Quiet** in **Actions → Configuration → Settings**.',
                    '- Consider temporarily stopping other heavy services until initial Ethereum sync completes.',
                    '- Run **Actions → Maintenance → System & Log Summary** to inspect every hardware sensor.',
                  ].join('\n'),
                })
                .catch(() => {})
            }

            if (assessment.critical) {
              return {
                result: 'failure',
                message:
                  mode === 'off'
                    ? i18n(
                        'Overheating! ${temps} — Enable Automatic thermal protection in Settings or check cooling',
                        { temps: tempSummary },
                      )
                    : i18n(
                        'Overheating! ${temps} — Heavy throttle (${allowed}/${total} cores, idle I/O); check airflow/cooling',
                        {
                          temps: tempSummary,
                          allowed: String(assessment.plan.allowedCores),
                          total: String(assessment.plan.totalCores),
                        },
                      ),
              }
            }

            if (assessment.level === 2) {
              return {
                result: 'loading',
                message: i18n(
                  '${temps} — Heavy thermal throttle (${allowed}/${total} cores, idle I/O) to cool down',
                  {
                    temps: tempSummary,
                    allowed: String(assessment.plan.allowedCores),
                    total: String(assessment.plan.totalCores),
                  },
                ),
              }
            }

            if (assessment.level === 1 && mode === 'auto') {
              return {
                result: 'loading',
                message: i18n(
                  '${temps} — Auto-throttled (${allowed}/${total} cores, low priority) to cool down',
                  {
                    temps: tempSummary,
                    allowed: String(assessment.plan.allowedCores),
                    total: String(assessment.plan.totalCores),
                  },
                ),
              }
            }

            if (assessment.warmWarning) {
              return {
                result: 'loading',
                message: i18n(
                  '${temps} — Running hot (auto-throttling disabled in Settings)',
                  { temps: tempSummary },
                ),
              }
            }

            if (mode === 'quiet') {
              return {
                result: 'success',
                message: i18n(
                  '${temps} • Low Heat mode (${allowed}/${total} cores)',
                  {
                    temps: tempSummary,
                    allowed: String(assessment.plan.allowedCores),
                    total: String(assessment.plan.totalCores),
                  },
                ),
              }
            }

            return {
              result: 'success',
              message: tempSummary,
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('resources', {
        ready: {
          display: i18n('System Resources'),
          trigger: sdk.trigger.statusTrigger(20_000, {
            starting: 5_000,
            loading: 10_000,
            failure: 10_000,
          }),
          fn: async () => {
            try {
              // Read host /proc from inside the subcontainer so LXCFS does not
              // virtualize /proc/meminfo to only this container's RAM usage.
              const rawRes = await execution
                .exec(buildHostProcSampleCommand(), { timeout: 10_000 })
                .catch(() => null)
              const snap =
                rawRes &&
                rawRes.exitCode === 0 &&
                typeof rawRes.stdout === 'string'
                  ? resourceSampler.sampleFromRaw(
                      parseRawHostProcBundle(rawRes.stdout),
                    )
                  : await resourceSampler.sample()
              const cpuPart =
                snap.cpuUsedPct !== null
                  ? `CPU ${Math.round(snap.cpuUsedPct)}% (load ${snap.load1m.toFixed(1)}/${snap.cpuCount})`
                  : `Load ${snap.load1m.toFixed(1)}/${snap.cpuCount}`

              let ramPart = ''
              if (
                snap.memTotalBytes !== null &&
                snap.memUsedPct !== null &&
                snap.memAvailableBytes !== null
              ) {
                lastHostMemAvailableBytes = snap.memAvailableBytes
                latestHostMemoryDiag = {
                  totalBytes: snap.memTotalBytes,
                  availableBytes: snap.memAvailableBytes,
                  usedPct: snap.memUsedPct,
                  nethermindRssBytes: snap.nethermindRssBytes,
                }
                const freeStr = formatStorageSize(snap.memAvailableBytes)
                const rssStr = snap.nethermindRssBytes
                  ? `; Nethermind ${formatStorageSize(snap.nethermindRssBytes)}`
                  : ''
                ramPart = `RAM ${Math.round(snap.memUsedPct)}% (${freeStr} free${rssStr})`
              }

              const summary = ramPart ? `${cpuPart} • ${ramPart}` : cpuPart

              const criticalMem =
                (snap.memUsedPct !== null &&
                  snap.memAvailableBytes !== null &&
                  snap.memUsedPct >= RESOURCE_THRESHOLDS.criticalMemUsedPct &&
                  snap.memAvailableBytes <
                    RESOURCE_THRESHOLDS.criticalMemAvailableBytes) ||
                (snap.memPsi !== null &&
                  snap.memPsi.fullAvg60 >=
                    RESOURCE_THRESHOLDS.criticalMemPsiFullAvg60)

              if (criticalMem) {
                const now = Date.now()
                const msg = i18n(
                  'Critically low RAM: ${summary}. Stop other heavy services or lower peer limit in Settings.',
                  { summary },
                )
                if (now - lastMemCriticalNotifyAt >= 2 * 60 * 60_000) {
                  lastMemCriticalNotifyAt = now
                  void sdk.notification
                    .create(effects, {
                      level: 'warning',
                      title: i18n('Critically Low Server Memory'),
                      message: msg,
                      data: [
                        '## Critically Low Server Memory',
                        '',
                        msg,
                        '',
                        '### Recommended steps',
                        '- Stop other memory-heavy services temporarily while Nethermind finishes syncing.',
                        '- Lower **Maximum execution peers** in **Actions → Configuration → Settings**.',
                        '- Run **Actions → Maintenance → System & Log Summary** to inspect memory usage and PSI pressure.',
                      ].join('\n'),
                    })
                    .catch(() => {})
                }
                return { result: 'failure', message: msg }
              }

              const highMem =
                (snap.memUsedPct !== null &&
                  snap.memUsedPct >= RESOURCE_THRESHOLDS.highMemUsedPct) ||
                (snap.memAvailableBytes !== null &&
                  snap.memAvailableBytes <
                    RESOURCE_THRESHOLDS.lowMemAvailableBytes) ||
                (snap.memPsi !== null &&
                  snap.memPsi.someAvg60 >=
                    RESOURCE_THRESHOLDS.highMemPsiSomeAvg60)

              if (highMem) {
                return {
                  result: 'loading',
                  message: i18n('High memory usage: ${summary}', { summary }),
                }
              }

              const highIo =
                (snap.cpuIowaitPct !== null &&
                  snap.cpuIowaitPct >= RESOURCE_THRESHOLDS.highIowaitPct) ||
                (snap.ioPsi !== null &&
                  snap.ioPsi.fullAvg60 >= RESOURCE_THRESHOLDS.highIoPsiAvg60)

              if (highIo) {
                const ioDetail =
                  snap.cpuIowaitPct !== null
                    ? `${Math.round(snap.cpuIowaitPct)}% I/O wait`
                    : `${Math.round(snap.ioPsi?.fullAvg60 ?? 0)}% I/O stall`
                return {
                  result: 'loading',
                  message: i18n('High disk load (${io}): ${summary}', {
                    io: ioDetail,
                    summary,
                  }),
                }
              }

              const maxedCpu =
                snap.sustainedHighCpu || snap.load1m > snap.cpuCount * 1.25

              if (maxedCpu) {
                return {
                  result: 'loading',
                  message: i18n('High CPU load: ${summary}', { summary }),
                }
              }

              return {
                result: 'success',
                message: summary,
              }
            } catch {
              return {
                result: 'loading',
                message: i18n('Reading system resources'),
              }
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('log-health', {
        ready: {
          display: i18n('Log Health'),
          trigger: sdk.trigger.statusTrigger(15_000, {
            starting: 5_000,
            failure: 10_000,
          }),
          fn: async () => {
            const { topIssue, minorWarnings15m } = logMonitor.snapshot()
            const statusKey = topIssue
              ? `${topIssue.severity}:${topIssue.kind}`
              : 'clean'
            const changed = statusKey !== lastLogStatus
            lastLogStatus = statusKey
            await logMonitor.persistDiagnostics(
              latestThrottleDiag,
              changed,
              latestHostMemoryDiag,
            )

            if (!topIssue) {
              return {
                result: 'success',
                message:
                  minorWarnings15m > 0
                    ? i18n(
                        'No issues detected (${count} minor sync notice(s) in last 15m)',
                        { count: String(minorWarnings15m) },
                      )
                    : i18n('No issues detected'),
              }
            }
            const message = formatLogIssue(topIssue)
            if (topIssue.severity === 'critical') {
              return { result: 'failure', message }
            }
            return {
              result: 'loading',
              waiting: topIssue.kind === 'consensus-silent',
              message,
            }
          },
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('storage', {
        ready: {
          display: i18n('Disk Space'),
          trigger: sdk.trigger.statusTrigger(300_000, {
            starting: 10_000,
            loading: 15_000,
            failure: 60_000,
          }),
          fn: async () => {
            try {
              let usage: { total: number; available: number } | null = null
              if (config.storage === LOCAL_STORAGE_ID) {
                usage = await localDiskUsage()
              } else {
                const res = await execution.exec(['df', '-PB1', '/chain'], {
                  timeout: 15_000,
                })
                if (res.exitCode !== 0 || typeof res.stdout !== 'string')
                  throw new Error('df failed')
                usage = parseDfBytes(res.stdout)
              }
              if (!usage) throw new Error('Unable to read disk usage')
              lastDiskUsage = usage
              const free = formatStorageSize(usage.available)
              const total = formatStorageSize(usage.total)
              const usedPct = String(
                Math.min(
                  100,
                  Math.max(
                    0,
                    Math.round(
                      ((usage.total - usage.available) / usage.total) * 100,
                    ),
                  ),
                ),
              )
              const now = Date.now()
              if (usage.available < DISK_CRITICAL_FREE_BYTES) {
                const msg = i18n(
                  'Critically low disk space: ${free} free of ${total} (${usedPct}% used). Free space or switch to a larger volume.',
                  { free, total, usedPct },
                )
                if (now - lastDiskCriticalNotifyAt >= 6 * 60 * 60_000) {
                  lastDiskCriticalNotifyAt = now
                  void sdk.notification
                    .create(effects, {
                      level: 'error',
                      title: i18n('Nethermind Disk Space Critical'),
                      message: msg,
                    })
                    .catch(() => {})
                }
                return { result: 'failure', message: msg }
              }
              if (usage.available < DISK_PRUNING_FREE_BYTES) {
                const msg = i18n(
                  '${free} free of ${total} (${usedPct}% used — low; state pruning needs at least 250 GiB free)',
                  { free, total, usedPct },
                )
                if (now - lastDiskLowNotifyAt >= 24 * 60 * 60_000) {
                  lastDiskLowNotifyAt = now
                  void sdk.notification
                    .create(effects, {
                      level: 'warning',
                      title: i18n('Nethermind Disk Space Low'),
                      message: msg,
                    })
                    .catch(() => {})
                }
                return { result: 'success', message: msg }
              }
              return {
                result: 'success',
                message: i18n('${free} free of ${total} (${usedPct}% used)', {
                  free,
                  total,
                  usedPct,
                }),
              }
            } catch {
              if (lastDiskUsage) {
                const free = formatStorageSize(lastDiskUsage.available)
                const total = formatStorageSize(lastDiskUsage.total)
                const usedPct = String(
                  Math.min(
                    100,
                    Math.max(
                      0,
                      Math.round(
                        ((lastDiskUsage.total - lastDiskUsage.available) /
                          lastDiskUsage.total) *
                          100,
                      ),
                    ),
                  ),
                )
                return {
                  result: 'success',
                  message: i18n('${free} free of ${total} (${usedPct}% used)', {
                    free,
                    total,
                    usedPct,
                  }),
                }
              }
              return {
                result: 'loading',
                message: i18n('Checking disk space'),
              }
            }
          },
        },
        requires: ['nethermind'],
      })
  }),
)
