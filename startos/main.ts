import { isIP } from 'node:net'
import { sdk } from './sdk'
import { i18n } from './i18n'
import { recordStorageSynced, storeJson } from './fileModels/store.json'
import {
  DISK_CRITICAL_FREE_BYTES,
  DISK_PRUNING_FREE_BYTES,
  ENGINE_API_PORT,
  HEAD_POLL_MS,
  LOCAL_STORAGE_ID,
  PEER_HOST_ID,
  WALLET_RPC_PORT,
  LineBuffer,
  SyncProgressTracker,
  adminRpcPort,
  asObject,
  chainHead,
  type ChainHead,
  computeMemoryBudget,
  computeSyncThreads,
  formatAgeShort,
  formatDuration,
  formatHostPort,
  formatStorageSize,
  formatSyncPercent,
  localDiskUsage,
  parseDfBytes,
  readExecutionChainStatus,
  retryRpcCheck,
  rpc,
  staleHead,
  storageReady,
  usedPercent,
  walletRpcUpstreamPort,
} from './utils'
import { SessionStatsTracker } from './explorer'
import { runWalletRpcProxy } from './walletRpcProxy'

const DISK_STALE_MS = 15 * 60_000
const executionRpcMessages = {
  retry: i18n('Nethermind RPC is busy; retrying…'),
  failure: i18n('Nethermind RPC is not responding'),
}
const waitingForConsensus = i18n('Execution is ready; waiting for consensus')

const num = (n: number) => n.toLocaleString('en-US')

/** Execution Sync's message for a head that is not fresh. */
function staleHeadMessage(head: ChainHead): string {
  const block = num(head.blockNumber ?? 0)
  switch (staleHead(head)) {
    case 'no-block':
      return waitingForConsensus
    case 'ahead-of-clock':
      return i18n(
        'At block ${block}, newest block is dated ${ahead} ahead of the server clock; check the server time',
        { block, ahead: formatAgeShort(-head.age) },
      )
    case 'old':
      return i18n(
        'At block ${block}, newest block is ${age} old; check the consensus client',
        { block, age: formatAgeShort(head.age) },
      )
  }
}

/** The same, as one part of the history download's progress. */
function staleHeadPart(head: ChainHead): string | null {
  switch (staleHead(head)) {
    case 'no-block':
      return null
    case 'ahead-of-clock':
      return i18n('Newest block dated ${ahead} ahead of the server clock', {
        ahead: formatAgeShort(-head.age),
      })
    case 'old':
      return i18n('Newest block ${age} old', {
        age: formatAgeShort(head.age),
      })
  }
}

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
    const storage = config?.storage
    if (!storage || !config?.memoryProfile || !storageReady(storage, grants))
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
      storage === LOCAL_STORAGE_ID
        ? base.mountVolume({
            volume: sdk.volumes.chain,
            subpath: null,
            mountpoint: '/chain',
            readonly: false,
          })
        : base.mountSharedVolume({
            id: storage,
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
    const stdout = new LineBuffer()
    const stderr = new LineBuffer()
    const syncProgress = new SyncProgressTracker()
    const sessionStats = new SessionStatsTracker()
    const trackLines = (lines: readonly string[]) => {
      syncProgress.feed(lines)
      sessionStats.feed(lines)
    }
    let fullySynced =
      (await storeJson
        .read((s) => s.storage === storage && s.fullySynced)
        .once()) ?? false
    let sawSyncing = false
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
            trackLines(stdout.push(chunk))
            void sessionStats.persist()
          },
          onStderr: (chunk) => {
            process.stderr.write(chunk)
            trackLines(stderr.push(chunk))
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
              unauthorizedHint: i18n(
                'This address needs your Wallet RPC token. In StartOS, open Nethermind, go to Actions → Wallet RPC URL, and copy the full URL from there. If you generated a new token, the old URL no longer works.',
              ),
              abort,
            })
            return null
          },
        },
        ready: {
          display: i18n('Wallet RPC'),
          trigger: sdk.trigger.statusTrigger(HEAD_POLL_MS, {
            starting: 1_000,
            failure: 5_000,
          }),
          fn: retryRpcCheck(
            executionRpcMessages,
            async function checkWalletRpc(signal) {
              const listening = await sdk.healthCheck.checkPortListening(
                effects,
                WALLET_RPC_PORT,
                {
                  successMessage: i18n('Wallet RPC is ready'),
                  errorMessage: i18n('Waiting for Wallet RPC'),
                  timeoutMessage: i18n('Waiting for Wallet RPC'),
                  timeout: 5_000,
                },
              )
              signal.throwIfAborted()
              if (listening.result !== 'success') return listening
              const status = await readExecutionChainStatus(
                rpcUpstreamPort,
                signal,
              )
              return chainHead(status)?.freshness === 'fresh'
                ? listening
                : {
                    result: 'loading',
                    message: i18n(
                      'Wallets may show stale data. Check Execution Sync.',
                    ),
                  }
            },
          ),
        },
        requires: ['nethermind'],
      })
      .addHealthCheck('execution-sync', {
        ready: {
          display: i18n('Execution Sync'),
          trigger: sdk.trigger.statusTrigger(HEAD_POLL_MS, {
            starting: 5_000,
            loading: 10_000,
            failure: 10_000,
          }),
          fn: retryRpcCheck(
            executionRpcMessages,
            async function checkExecutionSync(signal) {
              const status = await readExecutionChainStatus(
                rpcUpstreamPort,
                signal,
              )
              signal.throwIfAborted()
              const snap = syncProgress.snapshot()

              if (status.kind === 'syncing') {
                sawSyncing = true
                const { current, highest } = status
                // While old history downloads the head can still go stale: say so,
                // since Wallet RPC sends the user here.
                const staleHead =
                  status.head && status.head.freshness !== 'fresh'
                    ? staleHeadPart(status.head)
                    : null
                const target = highest && highest > 0 ? highest : snap.target
                const targetPart = target
                  ? i18n('Target block ${block}', { block: num(target) })
                  : null

                if (snap.phases.length > 0) {
                  const parts = snap.phases.map((p) => {
                    const vars = {
                      phase: p.label,
                      percent: formatSyncPercent(p.percent, p.completed),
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
                  if (staleHead) parts.push(staleHead)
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
                    message: waitingForConsensus,
                  }

                if (current && highest)
                  return {
                    result: 'loading',
                    message: [
                      i18n(
                        'Syncing blocks: ${current} / ${highest} (${percentage}%)',
                        {
                          current: num(current),
                          highest: num(highest),
                          percentage: formatSyncPercent(
                            (current / highest) * 100,
                          ),
                        },
                      ),
                      ...(staleHead ? [staleHead] : []),
                    ].join(' • '),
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

              const { blockNumber, age, freshness } = status
              if (freshness !== 'fresh') {
                if (freshness === 'syncing') sawSyncing = true
                return {
                  result: 'loading',
                  waiting: true,
                  message: staleHeadMessage(status),
                }
              }

              syncProgress.clear()
              if (!fullySynced) {
                const completion = await recordStorageSynced(
                  effects,
                  storage,
                  signal,
                ).catch(() => null)
                signal.throwIfAborted()
                if (completion) fullySynced = true
                if (completion === 'completed' && sawSyncing) {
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
            },
          ),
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
            signal.throwIfAborted()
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
          fn: retryRpcCheck(
            {
              retry: i18n('Peer counts temporarily unavailable; retrying…'),
              failure: i18n('Peer counts are unavailable'),
            },
            async (signal) => {
              const peers = await rpc('admin_peers', [true], adminPort, signal)
              if (!Array.isArray(peers)) throw new Error('Invalid peer list')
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
            },
          ),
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
              if (storage === LOCAL_STORAGE_ID) {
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
              signal.throwIfAborted()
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
              signal.throwIfAborted()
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
