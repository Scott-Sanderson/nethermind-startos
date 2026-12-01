import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  WALLET_RPC_PORT,
  asObject,
  formatAgeShort,
  formatDuration,
} from '../utils'
import {
  decodeBuilder,
  formatEth,
  formatGwei,
  localRpc,
  parseHexBigInt,
  parseHexNumber,
  readSessionStats,
  renderSparkline,
} from '../explorer'

type BlockSummary = {
  number: number
  timestamp: number
  txCount: number
  gasUsed: bigint
  gasLimit: bigint
  baseFeePerGas: bigint
  blobGasUsed: bigint
  blobs: number
  burnedWei: bigint
  builder: string
}

const BLOB_GAS_PER_BLOB = 131_072n
const RECENT_BLOCK_COUNT = 16

function pad(text: string, width: number): string {
  return text.length >= width
    ? text.slice(0, width)
    : text + ' '.repeat(width - text.length)
}

function parseBlock(raw: unknown): BlockSummary | null {
  const obj = asObject(raw)
  if (!obj) return null
  const number = parseHexNumber(obj.number)
  const timestamp = parseHexNumber(obj.timestamp)
  const gasUsed = parseHexBigInt(obj.gasUsed)
  const gasLimit = parseHexBigInt(obj.gasLimit)
  const baseFeePerGas = parseHexBigInt(obj.baseFeePerGas) ?? 0n
  const blobGasUsed = parseHexBigInt(obj.blobGasUsed) ?? 0n
  if (
    number === null ||
    timestamp === null ||
    gasUsed === null ||
    gasLimit === null
  )
    return null
  const txCount = Array.isArray(obj.transactions) ? obj.transactions.length : 0
  const blobs = Number(blobGasUsed / BLOB_GAS_PER_BLOB)
  const burnedWei = gasUsed * baseFeePerGas
  return {
    number,
    timestamp,
    txCount,
    gasUsed,
    gasLimit,
    baseFeePerGas,
    blobGasUsed,
    blobs,
    burnedWei,
    builder: decodeBuilder(obj.extraData),
  }
}

export const ethereumPulse = sdk.Action.withoutInput(
  'ethereum-pulse',
  async () => ({
    name: i18n('Ethereum Pulse'),
    description: i18n(
      'Inspect live Ethereum Mainnet gas & blob fees, EIP-1559 ETH burn, chain finality, block builders, mempool depth, and your node’s session validation scorecard — 100% directly from your own node.',
    ),
    warning: null,
    allowedStatuses: 'only-running',
    group: i18n('Explorer'),
    visibility: 'enabled',
  }),
  async () => {
    const store = await storeJson.read().once()
    const executionPort = store?.executionPort ?? 30303
    const adminPort = executionPort === 8546 ? 8547 : 8546

    let syncing: unknown
    let latestRaw: unknown
    let safeRaw: unknown
    let finalizedRaw: unknown
    let feeHistoryRaw: unknown
    let blobFeeRaw: unknown
    let priorityFeeRaw: unknown
    let txpoolRaw: unknown
    let nodeInfoRaw: unknown

    try {
      ;[
        syncing,
        latestRaw,
        safeRaw,
        finalizedRaw,
        feeHistoryRaw,
        blobFeeRaw,
        priorityFeeRaw,
        txpoolRaw,
        nodeInfoRaw,
      ] = await Promise.all([
        localRpc('eth_syncing', [], WALLET_RPC_PORT),
        localRpc('eth_getBlockByNumber', ['latest', false], WALLET_RPC_PORT),
        localRpc(
          'eth_getBlockByNumber',
          ['safe', false],
          WALLET_RPC_PORT,
        ).catch(() => null),
        localRpc(
          'eth_getBlockByNumber',
          ['finalized', false],
          WALLET_RPC_PORT,
        ).catch(() => null),
        localRpc(
          'eth_feeHistory',
          ['0x14', 'latest', [50]],
          WALLET_RPC_PORT,
        ).catch(() => null),
        localRpc('eth_blobBaseFee', [], WALLET_RPC_PORT).catch(() => null),
        localRpc('eth_maxPriorityFeePerGas', [], WALLET_RPC_PORT).catch(
          () => null,
        ),
        localRpc('txpool_status', [], adminPort).catch(() => null),
        localRpc('admin_nodeInfo', [], adminPort).catch(() => null),
      ])
    } catch {
      return {
        version: '1',
        title: i18n('Ethereum Pulse'),
        message: i18n(
          'Execution RPC is not ready yet. Wait for Nethermind to start and try again.',
        ),
        result: null,
      }
    }

    const latest = parseBlock(latestRaw)
    const session = await readSessionStats()
    if (!latest) {
      return {
        version: '1',
        title: i18n('Ethereum Pulse'),
        message: i18n(
          'Nethermind does not have a synced head block yet. Wait for initial sync to make progress and try again.',
        ),
        result: null,
      }
    }

    const safe = parseBlock(safeRaw)
    const finalized = parseBlock(finalizedRaw)

    // Fetch the preceding recent blocks in parallel for builders, TPS, and EIP-1559 burn.
    const blockNumbersToFetch: number[] = []
    for (
      let n = latest.number - 1;
      n >= Math.max(0, latest.number - (RECENT_BLOCK_COUNT - 1));
      n--
    ) {
      blockNumbersToFetch.push(n)
    }
    const olderBlocksRaw = await Promise.all(
      blockNumbersToFetch.map((n) =>
        localRpc(
          'eth_getBlockByNumber',
          [`0x${n.toString(16)}`, false],
          WALLET_RPC_PORT,
        ).catch(() => null),
      ),
    )
    const blocks: BlockSummary[] = [
      latest,
      ...olderBlocksRaw
        .map(parseBlock)
        .filter((b): b is BlockSummary => b !== null),
    ]

    const nowSec = Date.now() / 1000
    const headAgeSec = Math.max(0, nowSec - latest.timestamp)

    const md: string[] = []
    if (syncing !== false) {
      md.push(
        `⏳ _${i18n('Nethermind is currently syncing — showing live stats at your current synced height.')}_`,
        '',
      )
    }

    // 1. Chain Head & Finality
    const safeDelta = safe ? latest.number - safe.number : null
    const finDelta = finalized ? latest.number - finalized.number : null
    const finAgeSec = finalized
      ? Math.max(0, nowSec - finalized.timestamp)
      : null
    const finalityBadge =
      finDelta === null
        ? '—'
        : finDelta <= 128
          ? i18n('✅ Finality healthy (${blocks} blocks / ~${age} behind)', {
              blocks: String(finDelta),
              age: formatAgeShort(finAgeSec ?? finDelta * 12),
            })
          : i18n('⚠️ Finality lagging (${blocks} blocks behind)', {
              blocks: String(finDelta),
            })

    md.push(
      `### ⛓️ ${i18n('Chain Head & Finality')}`,
      `- **${i18n('Head')}**: #${latest.number.toLocaleString('en-US')} (${i18n('${age} ago', { age: formatAgeShort(headAgeSec) })})` +
        (safe
          ? ` • **${i18n('Safe')}**: #${safe.number.toLocaleString('en-US')} (-${safeDelta})`
          : '') +
        (finalized
          ? ` • **${i18n('Finalized')}**: #${finalized.number.toLocaleString('en-US')}`
          : ''),
      `- ${finalityBadge}`,
    )

    // 2. Gas & Blob Fee Market + 20-block Sparklines
    const baseFeeWei = latest.baseFeePerGas
    const priorityFeeWei = parseHexBigInt(priorityFeeRaw) ?? 0n
    const blobFeeWei = parseHexBigInt(blobFeeRaw)
    const totalFeePerGas = baseFeeWei + priorityFeeWei

    const feeHist = asObject(feeHistoryRaw)
    const baseFeeSeries = Array.isArray(feeHist?.baseFeePerGas)
      ? feeHist.baseFeePerGas
          .map(parseHexBigInt)
          .filter((v): v is bigint => v !== null)
          .map((v) => Number(v) / 1e9)
      : []
    const gasRatioSeries = Array.isArray(feeHist?.gasUsedRatio)
      ? feeHist.gasUsedRatio.filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        )
      : []

    md.push(
      '',
      `### ⛽ ${i18n('Gas & Blob Fee Market')}`,
      `- **${i18n('Base Fee')}**: \`${formatGwei(baseFeeWei)}\` • **${i18n('Priority Tip')}**: \`${formatGwei(priorityFeeWei)}\`` +
        (blobFeeWei !== null
          ? ` • **${i18n('Blob Base Fee')}**: \`${formatGwei(blobFeeWei)}\``
          : ''),
      `- **${i18n('Estimated Tx Costs')}**: ETH Transfer \`${formatEth(totalFeePerGas * 21_000n)}\` • ERC-20 \`${formatEth(totalFeePerGas * 65_000n)}\` • DEX Swap \`${formatEth(totalFeePerGas * 150_000n)}\``,
    )

    if (baseFeeSeries.length >= 2 || gasRatioSeries.length >= 2) {
      const sparkLines: string[] = []
      if (baseFeeSeries.length >= 2) {
        const minG = Math.min(...baseFeeSeries).toFixed(3)
        const maxG = Math.max(...baseFeeSeries).toFixed(3)
        sparkLines.push(
          `Base Fee (${baseFeeSeries.length}b): ${renderSparkline(baseFeeSeries)}  (${minG} – ${maxG} gwei)`,
        )
      }
      if (gasRatioSeries.length >= 2) {
        const avgPct = Math.round(
          (gasRatioSeries.reduce((a, b) => a + b, 0) / gasRatioSeries.length) *
            100,
        )
        sparkLines.push(
          `Fullness (${gasRatioSeries.length}b): ${renderSparkline(gasRatioSeries)}  (avg ${avgPct}%)`,
        )
      }
      md.push('```', ...sparkLines, '```')
    }

    // 3. EIP-1559 Burn & Recent Activity
    const windowBurnWei = blocks.reduce((acc, b) => acc + b.burnedWei, 0n)
    const windowTxs = blocks.reduce((acc, b) => acc + b.txCount, 0)
    const windowBlobs = blocks.reduce((acc, b) => acc + b.blobs, 0)
    const avgFullPct = Math.round(
      (blocks.reduce(
        (acc, b) =>
          acc + (b.gasLimit > 0n ? Number(b.gasUsed) / Number(b.gasLimit) : 0),
        0,
      ) /
        blocks.length) *
        100,
    )
    const spanSec =
      blocks.length >= 2
        ? Math.max(
            12,
            blocks[0].timestamp - blocks[blocks.length - 1].timestamp,
          )
        : 12
    const avgTps = (windowTxs / spanSec).toFixed(1)
    const burnPerHourWei =
      spanSec > 0 ? (windowBurnWei * 3600n) / BigInt(Math.round(spanSec)) : 0n

    const builderCounts = new Map<string, number>()
    for (const b of blocks) {
      builderCounts.set(b.builder, (builderCounts.get(b.builder) ?? 0) + 1)
    }
    const topBuilders = [...builderCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([name, count]) => `${name} (${count})`)
      .join(' • ')

    md.push(
      '',
      `### 🔥 ${i18n('EIP-1559 Burn & Network Activity')} (${i18n('last ${count} blocks', { count: String(blocks.length) })})`,
      `- **${i18n('ETH Burned')}**: \`${formatEth(latest.burnedWei)}\` (${i18n('latest block')}) • \`${formatEth(windowBurnWei)}\` (${blocks.length}b) • ~\`${formatEth(burnPerHourWei)}/hr\``,
      `- **${i18n('Throughput')}**: **${avgTps} TPS** (${windowTxs.toLocaleString('en-US')} txs) • **${avgFullPct}%** ${i18n('avg gas fullness')} • **${windowBlobs}** ${i18n('L2 blobs')}`,
      `- **${i18n('Block Builders')}**: ${topBuilders}`,
    )

    // 4. Local Mempool
    const txpool = asObject(txpoolRaw)
    const pendingTxs = parseHexNumber(txpool?.pending)
    const queuedTxs = parseHexNumber(txpool?.queued)
    if (pendingTxs !== null || queuedTxs !== null) {
      md.push(
        '',
        `### 📥 ${i18n('Local Mempool')}`,
        `- **${i18n('Pending')}**: ${(pendingTxs ?? 0).toLocaleString('en-US')} ${i18n('txs')} • **${i18n('Queued')}**: ${(queuedTxs ?? 0).toLocaleString('en-US')} ${i18n('txs')}`,
      )
    }

    // 5. Session Scorecard
    if (session) {
      const uptimeMs = Math.max(0, Date.now() - Date.parse(session.startedAt))
      const avgMs =
        session.singleBlocksTimed > 0
          ? (session.totalProcessMs / session.singleBlocksTimed).toFixed(1)
          : null
      const speedBits: string[] = []
      if (avgMs !== null) speedBits.push(`avg ${avgMs} ms`)
      if (session.minBlockMs !== null)
        speedBits.push(`fastest ${session.minBlockMs.toFixed(1)} ms`)
      if (session.maxBlockMs !== null)
        speedBits.push(`slowest ${session.maxBlockMs.toFixed(1)} ms`)
      if (session.peakMGasPerSec !== null)
        speedBits.push(`peak ${session.peakMGasPerSec.toFixed(0)} MGas/s`)

      md.push(
        '',
        `### 🏆 ${i18n('Your Node’s Session Scorecard')}`,
        `- **${i18n('Uptime')}**: ${formatDuration(uptimeMs)} • **${i18n('Blocks Verified')}**: ${session.blocksValidated.toLocaleString('en-US')} • **${i18n('Txs Verified')}**: ${session.txsVerified.toLocaleString('en-US')}`,
        `- **${i18n('Gas Executed')}**: ${session.totalMGas.toLocaleString('en-US', { maximumFractionDigits: 1 })} MGas • **${i18n('Blobs Verified')}**: ${session.blobsValidated.toLocaleString('en-US')}`,
      )
      if (speedBits.length > 0) {
        md.push(`- **${i18n('Execution Speed')}**: ${speedBits.join(' • ')}`)
      }
    }

    // Collapsible Recent Blocks Table
    const tableLines: string[] = [
      `${pad('Block', 11)} ${pad('Age', 7)} ${pad('Txs', 6)} ${pad('Full', 6)} ${pad('Base Fee', 12)} ${pad('Blobs', 6)} ${pad('Burned ETH', 14)} Builder`,
      '-'.repeat(84),
    ]
    for (const b of blocks) {
      const fullPct =
        b.gasLimit > 0n
          ? `${Math.round((Number(b.gasUsed) / Number(b.gasLimit)) * 100)}%`
          : '—'
      tableLines.push(
        `${pad(b.number.toLocaleString('en-US'), 11)} ${pad(formatAgeShort(Math.max(0, nowSec - b.timestamp)), 7)} ${pad(String(b.txCount), 6)} ${pad(fullPct, 6)} ${pad(formatGwei(b.baseFeePerGas), 12)} ${pad(String(b.blobs), 6)} ${pad(formatEth(b.burnedWei), 14)} ${b.builder}`,
      )
    }

    const nodeInfo = asObject(nodeInfoRaw)
    const members: Array<
      | {
          type: 'multiline'
          name: string
          description: string | null
          value: string
          copyable: boolean
          qr: boolean
          masked: boolean
          filename: string | null
        }
      | {
          type: 'single'
          name: string
          description: string | null
          value: string
          copyable: boolean
          qr: boolean
          masked: boolean
          launchable: boolean
        }
    > = [
      {
        type: 'multiline',
        name: i18n('Recent Blocks (${count})', {
          count: String(blocks.length),
        }),
        description: i18n(
          'Block-by-block gas utilization, base fee, L2 blobs, EIP-1559 burn, and builder.',
        ),
        value: tableLines.join('\n'),
        copyable: true,
        qr: false,
        masked: false,
        filename: 'nethermind-pulse.txt',
      },
    ]

    if (typeof nodeInfo?.name === 'string' && nodeInfo.name.length > 0) {
      members.push({
        type: 'single',
        name: i18n('Client Identity'),
        description: null,
        value: nodeInfo.name,
        copyable: true,
        qr: false,
        masked: false,
        launchable: false,
      })
    }

    return {
      version: '1',
      title: i18n('Ethereum Pulse'),
      message: md.join('\n'),
      result: {
        type: 'group',
        value: members,
      },
    }
  },
)
