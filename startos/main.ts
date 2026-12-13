import { isIP } from 'node:net'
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
  SyncProgressTracker,
  adminRpcPort,
  asObject,
  computeMemoryBudget,
  computeSyncThreads,
  formatAgeShort,
  formatDuration,
  formatHostPort,
  formatStorageSize,
  formatPercent,
  localDiskUsage,
  parseDfBytes,
  parseHexNumber,
  rpc,
  storageReady,
  usedPercent,
  walletRpcUpstreamPort,
} from './utils'
import { SessionStatsTracker } from './explorer'
import { runWalletRpcProxy } from './walletRpcProxy'

const DISK_STALE_MS = 15 * 60_000

const num = (n: number) => n.toLocaleString('en-US')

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

export const main = sdk.setupMain(async ({ effects: serviceEffects }) =>
  sdk.Daemons.dynamic(serviceEffects, async ({ effects }) => {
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

    const adminPort = adminRpcPort(config.executionPort)
    const rpcUpstreamPort = walletRpcUpstreamPort(config.executionPort)
    const base = sdk.Mounts.of().mountVolume({
      volume: sdk.volumes['engine-auth'],
      subpath: null,
      mountpoint: '/run/engine-auth',
      readonly: true,
    })
    const mounts =
      config.storage === LOCAL_STORAGE_ID
        ? base.mountVolume({
            volume: sdk.volumes.chain,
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
    let fullySynced =
      (await storeJson.read((s) => s.fullySynced).once()) ?? false
    let sawSyncing = false
    let syncConsecutiveErrors = 0
    let peersConsecutiveErrors = 0
    let diskCritical = false
    let firstDiskFailureAt: number | undefined
    let lastDisk: {
      result: { result: 'success' | 'failure'; message: string }
      at: number
    } | null = null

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
            '--JsonRpc.Host=127.0.0.1',
            `--JsonRpc.Port=${rpcUpstreamPort}`,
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
            sessionStats.feed(chunk)
            void sessionStats.persist()
          },
          onStderr: (chunk) => {
            process.stderr.write(chunk)
            syncProgress.feed(chunk)
            sessionStats.feed(chunk)
          },
          // RocksDB needs time to flush memtables on stop.
          sigtermTimeout: 120_000,
        },
        ready: {
          display: i18n('Engine API'),
          gracePeriod: 120_000,
          fn: () =>
            sdk.healthCheck.checkPortListening(effects, ENGINE_API_PORT, {
              successMessage: i18n('Engine API is ready'),
              errorMessage: i18n('Waiting for the execution engine'),
              timeoutMessage: i18n('Waiting for the execution engine'),
              timeout: 5_000,
            }),
        },
        requires: ['prepare-execution'],
      })
      .addDaemon('wallet-rpc-proxy', {
        subcontainer: null,
        uses: { listenPort: WALLET_RPC_PORT, upstreamPort: rpcUpstreamPort },
        exec: {
          fn: async (_sub, abort) => {
            await runWalletRpcProxy({
              // The token watch outlives each reconciliation pass.
              effects: serviceEffects,
              listenPort: WALLET_RPC_PORT,
              upstreamPort: rpcUpstreamPort,
              abort,
            })
            return null
          },
        },
        ready: {
          display: i18n('Wallet RPC'),
          fn: () =>
            sdk.healthCheck.checkPortListening(effects, WALLET_RPC_PORT, {
              successMessage: i18n('Wallet RPC is ready'),
              errorMessage: i18n('Waiting for Wallet RPC'),
              timeoutMessage: i18n('Waiting for Wallet RPC'),
              timeout: 5_000,
            }),
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('execution-sync', {
        ready: {
          display: i18n('Execution Sync'),
          trigger: sdk.trigger.statusTrigger(30_000, {
            starting: 5_000,
            loading: 10_000,
            failure: 10_000,
          }),
          fn: async (signal) => {
            try {
              const syncing = await rpc(
                'eth_syncing',
                [],
                rpcUpstreamPort,
                signal,
              )
              syncConsecutiveErrors = 0
              const snap = syncProgress.snapshot()

              if (syncing !== false) {
                sawSyncing = true
                const details = asObject(syncing)
                if (!details) throw new Error('Invalid sync status')
                const current = parseHexNumber(details.currentBlock)
                const highest = parseHexNumber(details.highestBlock)
                const target = highest && highest > 0 ? highest : snap.target
                const targetPart = target
                  ? i18n('Target block ${block}', { block: num(target) })
                  : null

                if (snap.phases.length > 0) {
                  const parts = snap.phases.map((p) => {
                    const vars = {
                      phase: p.label,
                      percent: formatPercent(p.percent),
                    }
                    if (p.etaMs)
                      return i18n('${phase}: ${percent}% (~${eta} left)', {
                        ...vars,
                        eta: formatDuration(p.etaMs),
                      })
                    if (p.currentItems && p.totalItems)
                      return i18n(
                        '${phase}: ${percent}% (${current}/${total})',
                        {
                          ...vars,
                          current: p.currentItems,
                          total: p.totalItems,
                        },
                      )
                    return i18n('${phase}: ${percent}%', vars)
                  })
                  if (current && highest)
                    parts.push(
                      i18n('Block ${current} / ${highest}', {
                        current: num(current),
                        highest: num(highest),
                      }),
                    )
                  else if (targetPart) parts.push(targetPart)
                  return { result: 'loading', message: parts.join(' • ') }
                }

                if (snap.clearingDbSince !== null) {
                  return {
                    result: 'loading',
                    message: [
                      i18n(
                        'Preparing Snap Sync: clearing previous state DB (${elapsed})',
                        {
                          elapsed: formatDuration(
                            Date.now() - snap.clearingDbSince,
                          ),
                        },
                      ),
                      ...(targetPart ? [targetPart] : []),
                    ].join(' • '),
                  }
                }

                if (current === 0 && highest === 0)
                  return {
                    result: 'loading',
                    waiting: true,
                    message: i18n('Execution is ready; waiting for consensus'),
                  }

                if (current && highest)
                  return {
                    result: 'loading',
                    message: i18n(
                      'Syncing blocks: ${current} / ${highest} (${percentage}%)',
                      {
                        current: num(current),
                        highest: num(highest),
                        percentage: Math.min(
                          99.9,
                          (current / highest) * 100,
                        ).toFixed(1),
                      },
                    ),
                  }

                if (snap.header && snap.target)
                  return {
                    result: 'loading',
                    message: snap.pivot
                      ? i18n(
                          'Syncing state nodes (pivot ${pivot}) • Header ${header} / ${target}',
                          {
                            pivot: num(snap.pivot),
                            header: num(snap.header),
                            target: num(snap.target),
                          },
                        )
                      : i18n(
                          'Syncing state nodes • Header ${header} / ${target}',
                          {
                            header: num(snap.header),
                            target: num(snap.target),
                          },
                        ),
                  }

                if (target)
                  return {
                    result: 'loading',
                    message: i18n('Syncing state (target block ${highest})', {
                      highest: num(target),
                    }),
                  }
                return {
                  result: 'loading',
                  message: i18n('Execution is syncing'),
                }
              }

              const latest = asObject(
                await rpc(
                  'eth_getBlockByNumber',
                  ['latest', false],
                  rpcUpstreamPort,
                  signal,
                ),
              )
              const timestamp = parseHexNumber(latest?.timestamp)
              const blockNumber = parseHexNumber(latest?.number)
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
                            block: num(blockNumber),
                            age: formatAgeShort(age),
                          },
                        )
                      : i18n('Execution is ready; waiting for consensus'),
                }
              }

              syncProgress.clear()
              if (!fullySynced && !signal.aborted) {
                fullySynced = true
                if (sawSyncing) {
                  void sdk.notification
                    .create(effects, {
                      level: 'success',
                      title: i18n('Execution Sync Complete'),
                      message: blockNumber
                        ? i18n(
                            'Nethermind has finished syncing Ethereum Mainnet at block ${block}.',
                            { block: num(blockNumber) },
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
                const vars = {
                  block: num(blockNumber),
                  age: formatAgeShort(age),
                }
                return {
                  result: 'success',
                  message:
                    snap.lastBlockMs !== null
                      ? i18n(
                          'Synced at block ${block} (head ${age} ago • ${ms} ms/block)',
                          { ...vars, ms: String(Math.round(snap.lastBlockMs)) },
                        )
                      : i18n(
                          'Synced at block ${block} (head ${age} ago)',
                          vars,
                        ),
                }
              }
              return {
                result: 'success',
                message: i18n('Execution is synced'),
              }
            } catch {
              // A stopped check's result is discarded; it must not count as a failure.
              if (signal.aborted) return { result: 'starting', message: null }
              syncConsecutiveErrors++
              if (syncConsecutiveErrors < 2) {
                return {
                  result: 'loading',
                  message: i18n('Nethermind RPC is busy; retrying…'),
                }
              }
              return {
                result: 'failure',
                message: i18n('Nethermind RPC is not responding'),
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
          fn: async (signal) => {
            const peerInfo = await sdk.host
              .getOwn(effects, PEER_HOST_ID, (host) => {
                const binding = host?.bindings[config.executionPort]
                if (!binding) return null
                const enabledPublicIps = new Set(
                  binding.addresses.effective
                    .filter(
                      ({ public: isPublic, metadata }) =>
                        isPublic &&
                        (metadata.kind === 'ipv4' || metadata.kind === 'ipv6'),
                    )
                    .map((a) => a.hostname),
                )
                return {
                  assignedPort: binding.net.assignedPort ?? null,
                  enabledPublicIps,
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
                  'Peer port was reassigned to ${assigned} (configured ${configured}). Set the external port on Peer Network to match.',
                  {
                    assigned: String(peerInfo.assignedPort),
                    configured: String(config.executionPort),
                  },
                ),
              }

            const enabled = peerInfo.enabledPublicIps
            if (enabled.size === 0)
              return {
                result: 'success',
                message: i18n(
                  'Outbound only on port ${port}. Enable a public IP on Peer Network for inbound peers.',
                  { port: String(config.executionPort) },
                ),
              }

            const nodeInfo = await rpc('admin_nodeInfo', [], adminPort, signal)
              .then(asObject)
              .catch(() => null)
            const advertisedIp =
              typeof nodeInfo?.ip === 'string' ? nodeInfo.ip : ''
            const advertisedFamily = isIP(advertisedIp)
            const candidates = [...enabled]
            if (advertisedFamily && !enabled.has(advertisedIp))
              candidates.push(advertisedIp)
            const gw = await sdk.host.getAddressGateways(
              effects,
              PEER_HOST_ID,
              candidates,
            )
            const matchingOutbound = gw.addresses.filter(
              (entry) =>
                enabled.has(entry.address) && entry.gateway === gw.outbound,
            )

            if (matchingOutbound.length === 0)
              return {
                result: 'loading',
                waiting: true,
                message: i18n(
                  'Inbound Peer Network gateway does not match Outbound Gateway. Finish switching both to the same gateway.',
                ),
              }

            // Node info exposes only the primary advertised IP.
            const sameFamily = matchingOutbound.find(
              (entry) => isIP(entry.address) === advertisedFamily,
            )
            const advertisedGateway = gw.addresses.find(
              (entry) => entry.address === advertisedIp,
            )?.gateway
            if (sameFamily && advertisedGateway !== gw.outbound) {
              return {
                result: 'loading',
                message: i18n(
                  'Advertising ${advertised} instead of ${expected}. Restart Nethermind to apply the new gateway.',
                  { advertised: advertisedIp, expected: sameFamily.address },
                ),
              }
            }

            const active = matchingOutbound[0].address
            const endpoint = formatHostPort(active, config.executionPort)
            const otherCount = enabled.size - 1
            return {
              result: 'success',
              message: otherCount
                ? i18n(
                    'Inbound and outbound gateways match for ${endpoint}; ${count} other public address(es) enabled',
                    { endpoint, count: String(otherCount) },
                  )
                : i18n('Inbound and outbound gateways match for ${endpoint}', {
                    endpoint,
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
          fn: async (signal) => {
            try {
              const peers = await rpc('admin_peers', [true], adminPort, signal)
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
              // A stopped check's result is discarded; it must not count as a failure.
              if (signal.aborted) return { result: 'starting', message: null }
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
      .addHealthCheck('storage', {
        ready: {
          display: i18n('Disk Space'),
          trigger: sdk.trigger.statusTrigger(300_000, {
            starting: 10_000,
            loading: 15_000,
            failure: 60_000,
          }),
          fn: async (signal) => {
            try {
              let usage
              if (config.storage === LOCAL_STORAGE_ID) {
                usage = await localDiskUsage()
              } else {
                const res = await execution.exec(['df', '-PB1', '/chain'], {
                  timeout: 15_000,
                  abort: signal,
                })
                if (res.exitCode !== 0 || typeof res.stdout !== 'string')
                  throw new Error('df failed')
                usage = parseDfBytes(res.stdout)
              }
              if (!usage) throw new Error('Unable to read disk usage')
              const vars = {
                free: formatStorageSize(usage.available),
                total: formatStorageSize(usage.total),
                usedPct: String(usedPercent(usage)),
              }
              const wasCritical = diskCritical
              diskCritical = usage.available < DISK_CRITICAL_FREE_BYTES
              let result: { result: 'success' | 'failure'; message: string }
              if (diskCritical) {
                result = {
                  result: 'failure',
                  message: i18n(
                    'Critically low disk space: ${free} free of ${total} (${usedPct}% used). Free space or switch to a larger volume.',
                    vars,
                  ),
                }
                if (!wasCritical)
                  void sdk.notification
                    .create(effects, {
                      level: 'error',
                      title: i18n('Nethermind Disk Space Critical'),
                      message: result.message,
                    })
                    .catch(() => {})
              } else {
                result = {
                  result: 'success',
                  message:
                    usage.available < DISK_PRUNING_FREE_BYTES
                      ? i18n(
                          '${free} free of ${total} (${usedPct}% used — low; state pruning needs at least 250 GiB free)',
                          vars,
                        )
                      : i18n(
                          '${free} free of ${total} (${usedPct}% used)',
                          vars,
                        ),
                }
              }
              lastDisk = { result, at: Date.now() }
              return result
            } catch {
              // A stopped check's result is discarded; it must not count as a failure.
              if (signal.aborted) return { result: 'starting', message: null }
              const now = Date.now()
              const staleSince = lastDisk?.at ?? (firstDiskFailureAt ??= now)
              const staleMs = now - staleSince
              if (staleMs < DISK_STALE_MS)
                return (
                  lastDisk?.result ?? {
                    result: 'loading',
                    message: i18n('Checking disk space'),
                  }
                )
              return {
                result: 'failure',
                message: i18n(
                  'Unable to read disk space for ${elapsed}. Check that the blockchain storage drive is mounted and healthy.',
                  { elapsed: formatDuration(staleMs) },
                ),
              }
            }
          },
        },
        requires: ['nethermind'],
      })
  }),
)
