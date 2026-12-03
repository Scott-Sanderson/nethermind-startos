import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  LogIssueKind,
  computeMemoryBudget,
  formatStorageSize,
  readPersistedDiagnostics,
} from '../utils'
import {
  SystemResourceSampler,
  computeSyncThreads,
  readThermalSensors,
} from '../systemMonitor'

function categoryLabel(kind: LogIssueKind): string {
  switch (kind) {
    case 'oom':
      return i18n('Server out-of-memory errors')
    case 'oom-heap':
      return i18n('Memory profile heap-limit errors')
    case 'storage-error':
      return i18n('Storage / database errors')
    case 'jwt-auth':
      return i18n('Engine JWT authentication errors')
    case 'clock-skew':
      return i18n('System clock skew warnings')
    case 'consensus-silent':
      return i18n('Consensus client silence notices')
    case 'snap-restarted':
      return i18n('Snap sync restart notices')
    case 'recovered-restart':
      return i18n('Post-error recovery restarts')
    case 'error-burst':
      return i18n('Error bursts / fatal errors')
  }
}

export const diagnostics = sdk.Action.withoutInput(
  'diagnostics',
  async () => ({
    name: i18n('System & Log Summary'),
    description: i18n(
      'View a copyable diagnostic summary of temperatures, thermal throttling, system resources, and recent Nethermind log health.',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Maintenance'),
    visibility: 'enabled',
  }),
  async () => {
    const sampler = new SystemResourceSampler()
    const [store, thermal, resources, persisted] = await Promise.all([
      storeJson.read().once(),
      readThermalSensors(),
      sampler.sample(),
      readPersistedDiagnostics(),
    ])

    const budget = computeMemoryBudget(store?.memoryProfile ?? 'shared')
    const lines: string[] = [
      i18n('=== Nethermind Diagnostics ==='),
      `Timestamp: ${new Date().toISOString()}`,
      `History mode: ${store?.history ?? 'unknown'} | Peer port: ${store?.executionPort ?? 'unknown'} | Max peers: ${store?.executionPeers ?? 'unknown'}`,
      `Memory profile: ${store?.memoryProfile ?? 'unset'} | Thermal protection: ${store?.thermalProtection ?? 'auto'}`,
      `Memory budget: container ${formatStorageSize(budget.containerRamBytes)}, Db.SharedBlockCache ${formatStorageSize(budget.dbSharedBlockCacheBytes)}, Db.StateRowCache ${formatStorageSize(budget.dbStateRowCacheBytes)}, Pruning.CacheMb ${budget.pruningCacheMb} MB, FlatDb.BlockCache ${formatStorageSize(budget.flatBlockCacheBytes)}, FlatDb.CompressedNodeBuffer ${formatStorageSize(budget.flatCompressedNodeBufferBytes)}, PreWarming=${budget.blocksPreWarming}, Decommit=${budget.mergeCollectionsPerDecommit}, TxPool=${budget.txPoolSize}/${budget.txPoolBlobCacheSize}, DOTNET_gcServer=${budget.dotnetGcServer}, DATAS=${budget.dotnetGcDynamicAdaptationMode}, DOTNET_GCHeapHardLimit ${formatStorageSize(budget.dotnetGcHardLimitBytes)} (${budget.dotnetGcHardLimitHex}), ConserveMemory=${budget.dotnetGcConserveMemory}, Sync threads ${computeSyncThreads(resources.cpuCount)}`,
      '',
      i18n('=== Thermal Sensors ==='),
    ]

    if (thermal.sensors.length === 0) {
      lines.push(i18n('No hardware temperature sensors detected.'))
    } else {
      lines.push(
        `Summary: CPU=${thermal.cpuC !== null ? `${thermal.cpuC.toFixed(1)}°C` : 'n/a'}, NVMe=${thermal.nvmeC !== null ? `${thermal.nvmeC.toFixed(1)}°C` : 'n/a'}, Max=${thermal.maxC !== null ? `${thermal.maxC.toFixed(1)}°C (${thermal.hottestLabel})` : 'n/a'}`,
      )
      for (const s of thermal.sensors) {
        lines.push(
          `  - [${s.category}] ${s.chip} / ${s.label}: ${s.tempC.toFixed(1)}°C`,
        )
      }
    }

    if (persisted?.throttle) {
      const t = persisted.throttle
      lines.push(
        `Active throttle: level ${t.level} (${t.allowedCores}/${t.totalCores} cores: ${t.cpuList}, mode=${t.mode}, critical=${t.critical})`,
      )
    }

    lines.push('', i18n('=== System Resources ==='))
    lines.push(
      `Load average (1m / 5m): ${resources.load1m.toFixed(2)} / ${resources.load5m.toFixed(2)} (${resources.cpuCount} logical CPUs)`,
    )
    const hostMem = persisted?.hostMemory
    if (hostMem) {
      const rss = hostMem.nethermindRssBytes
        ? `, Nethermind RSS ${formatStorageSize(hostMem.nethermindRssBytes)}`
        : ''
      lines.push(
        `Memory: ${hostMem.usedPct.toFixed(1)}% used (${formatStorageSize(hostMem.availableBytes)} available of ${formatStorageSize(hostMem.totalBytes)}${rss})`,
      )
    } else if (
      resources.memTotalBytes &&
      resources.memAvailableBytes !== null
    ) {
      const usedPct = resources.memUsedPct?.toFixed(1) ?? '?'
      const rss = resources.nethermindRssBytes
        ? `, Nethermind RSS ${formatStorageSize(resources.nethermindRssBytes)}`
        : ''
      lines.push(
        `Memory: ${usedPct}% used (${formatStorageSize(resources.memAvailableBytes)} available of ${formatStorageSize(resources.memTotalBytes)}${rss})`,
      )
    }
    if (resources.cpuPsi || resources.memPsi || resources.ioPsi) {
      const psiParts: string[] = []
      if (resources.cpuPsi)
        psiParts.push(`CPU some60=${resources.cpuPsi.someAvg60.toFixed(1)}%`)
      if (resources.memPsi)
        psiParts.push(
          `RAM some60=${resources.memPsi.someAvg60.toFixed(1)}%/full60=${resources.memPsi.fullAvg60.toFixed(1)}%`,
        )
      if (resources.ioPsi)
        psiParts.push(
          `IO some60=${resources.ioPsi.someAvg60.toFixed(1)}%/full60=${resources.ioPsi.fullAvg60.toFixed(1)}%`,
        )
      lines.push(`Linux PSI pressure: ${psiParts.join(' | ')}`)
    }

    lines.push('', i18n('=== Log Health ==='))
    if (!persisted) {
      lines.push(
        i18n(
          'No log telemetry recorded yet for this boot. Start Nethermind and try again.',
        ),
      )
    } else {
      lines.push(
        `Status: ${persisted.status} | Session started: ${persisted.startedAt} | Updated: ${persisted.updatedAt}`,
      )
      lines.push(
        `Lines scanned: ${persisted.linesScanned.toLocaleString('en-US')} (benign ignored: ${persisted.benignIgnored.toLocaleString('en-US')}, minor warnings 15m: ${persisted.minorWarnings15m})`,
      )
      for (const [kind, stats] of Object.entries(persisted.categories) as [
        LogIssueKind,
        { total: number; lastSeen: string | null },
      ][]) {
        const seen = stats.lastSeen ? ` (last seen ${stats.lastSeen})` : ''
        lines.push(`  - ${categoryLabel(kind)}: ${stats.total}${seen}`)
      }
      if (persisted.recentLines.length > 0) {
        lines.push('', i18n('Recent notable log lines:'))
        for (const entry of persisted.recentLines) {
          lines.push(`  [${entry.time}] [${entry.kind}] ${entry.line}`)
        }
      } else {
        lines.push(i18n('No notable errors or warnings recorded this run.'))
      }
    }

    return {
      version: '1',
      title: i18n('System & Log Summary'),
      message: i18n(
        'Copy or download this summary when troubleshooting or monitoring server health.',
      ),
      result: {
        type: 'multiline',
        value: lines.join('\n'),
        copyable: true,
        qr: false,
        masked: false,
        filename: 'nethermind-diagnostics.txt',
      },
    }
  },
)
