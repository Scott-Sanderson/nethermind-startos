import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  DEFAULT_P2P_PORT,
  adminRpcPort,
  asObject,
  formatAgeShort,
  formatDuration,
  pad,
  parseHexBigInt,
  parseHexNumber,
  rpc,
  walletRpcUpstreamPort,
} from '../utils'
import {
  decodeBuilder,
  formatEth,
  formatGwei,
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
  blobs: number
  burnedWei: bigint
  builder: string
}

const BLOB_GAS_PER_BLOB = 131_072n
const RECENT_BLOCK_COUNT = 16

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
  return {
    number,
    timestamp,
    txCount: Array.isArray(obj.transactions) ? obj.transactions.length : 0,
    gasUsed,
    gasLimit,
    baseFeePerGas,
    blobs: Number(blobGasUsed / BLOB_GAS_PER_BLOB),
    burnedWei: gasUsed * baseFeePerGas,
    builder: decodeBuilder(obj.extraData),
  }
}

const fullness = (b: BlockSummary) =>
  b.gasLimit > 0n ? Number(b.gasUsed) / Number(b.gasLimit) : 0

const num = (n: number) => n.toLocaleString('en-US')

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
    const executionPort = store?.executionPort ?? DEFAULT_P2P_PORT
    const walletPort = walletRpcUpstreamPort(executionPort)
    const adminPort = adminRpcPort(executionPort)
    const optional = (
      method: string,
      params: unknown[] = [],
      port = walletPort,
    ) => rpc(method, params, port).catch(() => null)

    let results: unknown[]
    try {
      results = await Promise.all([
        rpc('eth_syncing', [], walletPort),
        rpc('eth_getBlockByNumber', ['latest', false], walletPort),
        optional('eth_getBlockByNumber', ['safe', false]),
        optional('eth_getBlockByNumber', ['finalized', false]),
        optional('eth_feeHistory', ['0x14', 'latest', [50]]),
        optional('eth_blobBaseFee'),
        optional('eth_maxPriorityFeePerGas'),
        optional('txpool_status', [], adminPort),
        optional('admin_nodeInfo', [], adminPort),
      ])
    } catch {
      return {
        version: '1',
        title: i18n('Ethereum Pulse'),
        message: i18n(
          'Wallet RPC is not ready yet. Wait for Nethermind to start and try again.',
        ),
        result: null,
      }
    }
    const [
      syncing,
      latestRaw,
      safeRaw,
      finalizedRaw,
      feeHistoryRaw,
      blobFeeRaw,
      priorityFeeRaw,
      txpoolRaw,
      nodeInfoRaw,
    ] = results

    const latest = parseBlock(latestRaw)
    if (!latest || latest.number === 0) {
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

    const olderBlocksRaw = await Promise.all(
      Array.from(
        { length: Math.min(RECENT_BLOCK_COUNT - 1, latest.number) },
        (_, i) =>
          optional('eth_getBlockByNumber', [
            `0x${(latest.number - 1 - i).toString(16)}`,
            false,
          ]),
      ),
    )
    const blocks = [
      latest,
      ...olderBlocksRaw
        .map(parseBlock)
        .filter((b): b is BlockSummary => b !== null),
    ]

    const nowSec = Date.now() / 1000
    const md: string[] = []
    if (syncing !== false) {
      md.push(
        `⏳ _${i18n('Nethermind is currently syncing — showing live stats at your current synced height.')}_`,
        '',
      )
    }

    const headParts = [
      i18n('**Head**: #${block} (${age} ago)', {
        block: num(latest.number),
        age: formatAgeShort(nowSec - latest.timestamp),
      }),
    ]
    if (safe)
      headParts.push(
        i18n('**Safe**: #${block} (-${delta})', {
          block: num(safe.number),
          delta: String(latest.number - safe.number),
        }),
      )
    if (finalized)
      headParts.push(
        i18n('**Finalized**: #${block}', { block: num(finalized.number) }),
      )
    md.push(
      `### ⛓️ ${i18n('Chain Head & Finality')}`,
      `- ${headParts.join(' • ')}`,
    )
    if (finalized) {
      const finDelta = latest.number - finalized.number
      md.push(
        `- ${
          finDelta <= 128
            ? i18n('✅ Finality healthy (${blocks} blocks / ~${age} behind)', {
                blocks: String(finDelta),
                age: formatAgeShort(nowSec - finalized.timestamp),
              })
            : i18n('⚠️ Finality lagging (${blocks} blocks behind)', {
                blocks: String(finDelta),
              })
        }`,
      )
    }

    const baseFeeWei = latest.baseFeePerGas
    const priorityFeeWei = parseHexBigInt(priorityFeeRaw) ?? 0n
    const blobFeeWei = parseHexBigInt(blobFeeRaw)
    const totalFeePerGas = baseFeeWei + priorityFeeWei
    const feeParts = [
      i18n('**Base Fee**: `${base}` • **Priority Tip**: `${tip}`', {
        base: formatGwei(baseFeeWei),
        tip: formatGwei(priorityFeeWei),
      }),
    ]
    if (blobFeeWei !== null)
      feeParts.push(
        i18n('**Blob Base Fee**: `${fee}`', { fee: formatGwei(blobFeeWei) }),
      )
    md.push(
      '',
      `### ⛽ ${i18n('Gas & Blob Fee Market')}`,
      `- ${feeParts.join(' • ')}`,
      `- ${i18n(
        '**Estimated Tx Costs**: ETH Transfer `${transfer}` • ERC-20 `${erc20}` • DEX Swap `${swap}`',
        {
          transfer: formatEth(totalFeePerGas * 21_000n),
          erc20: formatEth(totalFeePerGas * 65_000n),
          swap: formatEth(totalFeePerGas * 150_000n),
        },
      )}`,
    )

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
    const sparkLines: string[] = []
    if (baseFeeSeries.length >= 2)
      sparkLines.push(
        i18n('Base Fee (${count}b): ${spark}  (${min} – ${max} gwei)', {
          count: String(baseFeeSeries.length),
          spark: renderSparkline(baseFeeSeries),
          min: Math.min(...baseFeeSeries).toFixed(3),
          max: Math.max(...baseFeeSeries).toFixed(3),
        }),
      )
    if (gasRatioSeries.length >= 2)
      sparkLines.push(
        i18n('Fullness (${count}b): ${spark}  (avg ${avg}%)', {
          count: String(gasRatioSeries.length),
          spark: renderSparkline(gasRatioSeries),
          avg: String(
            Math.round(
              (gasRatioSeries.reduce((a, b) => a + b, 0) /
                gasRatioSeries.length) *
                100,
            ),
          ),
        }),
      )
    if (sparkLines.length > 0) md.push('```', ...sparkLines, '```')

    const windowBurnWei = blocks.reduce((acc, b) => acc + b.burnedWei, 0n)
    const windowTxs = blocks.reduce((acc, b) => acc + b.txCount, 0)
    const spanSec =
      blocks.length >= 2
        ? Math.max(
            12,
            blocks[0].timestamp - blocks[blocks.length - 1].timestamp,
          )
        : 12
    const builderCounts = new Map<string, number>()
    for (const b of blocks)
      builderCounts.set(b.builder, (builderCounts.get(b.builder) ?? 0) + 1)
    const topBuilders = [...builderCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([name, count]) => {
        // Block builder labels are chain data, not Markdown.
        const fence = '`'.repeat(1 + (name.match(/`/g)?.length ?? 0))
        return `${fence} ${name} ${fence} (${count})`
      })
      .join(' • ')

    md.push(
      '',
      `### 🔥 ${i18n('EIP-1559 Burn & Network Activity (last ${count} blocks)', { count: String(blocks.length) })}`,
      `- ${i18n(
        '**ETH Burned**: `${latest}` (latest block) • `${window}` (${count}b) • ~`${perHour}/hr`',
        {
          latest: formatEth(latest.burnedWei),
          window: formatEth(windowBurnWei),
          count: String(blocks.length),
          perHour: formatEth(
            (windowBurnWei * 3600n) / BigInt(Math.round(spanSec)),
          ),
        },
      )}`,
      `- ${i18n(
        '**Throughput**: **${tps} TPS** (${txs} txs) • **${fullness}%** avg gas fullness • **${blobs}** L2 blobs',
        {
          tps: (windowTxs / spanSec).toFixed(1),
          txs: num(windowTxs),
          fullness: String(
            Math.round(
              (blocks.reduce((acc, b) => acc + fullness(b), 0) /
                blocks.length) *
                100,
            ),
          ),
          blobs: String(blocks.reduce((acc, b) => acc + b.blobs, 0)),
        },
      )}`,
      `- ${i18n('**Block Builders**: ${builders}', { builders: topBuilders })}`,
    )

    const txpool = asObject(txpoolRaw)
    const pendingTxs = parseHexNumber(txpool?.pending)
    const queuedTxs = parseHexNumber(txpool?.queued)
    if (pendingTxs !== null || queuedTxs !== null) {
      md.push(
        '',
        `### 📥 ${i18n('Local Mempool')}`,
        `- ${i18n('**Pending**: ${pending} txs • **Queued**: ${queued} txs', {
          pending: num(pendingTxs ?? 0),
          queued: num(queuedTxs ?? 0),
        })}`,
      )
    }

    const session = await readSessionStats()
    if (session) {
      const speedBits: string[] = []
      if (session.singleBlocksTimed > 0)
        speedBits.push(
          i18n('avg ${ms} ms', {
            ms: (session.totalProcessMs / session.singleBlocksTimed).toFixed(1),
          }),
        )
      if (session.minBlockMs !== null)
        speedBits.push(
          i18n('fastest ${ms} ms', { ms: session.minBlockMs.toFixed(1) }),
        )
      if (session.maxBlockMs !== null)
        speedBits.push(
          i18n('slowest ${ms} ms', { ms: session.maxBlockMs.toFixed(1) }),
        )
      if (session.peakMGasPerSec !== null)
        speedBits.push(
          i18n('peak ${mgas} MGas/s', {
            mgas: session.peakMGasPerSec.toFixed(0),
          }),
        )

      md.push(
        '',
        `### 🏆 ${i18n('Your Node’s Session Scorecard')}`,
        `- ${i18n(
          '**Uptime**: ${uptime} • **Blocks Verified**: ${blocks} • **Txs Verified**: ${txs}',
          {
            uptime: formatDuration(
              Math.max(0, Date.now() - Date.parse(session.startedAt)),
            ),
            blocks: num(session.blocksValidated),
            txs: num(session.txsVerified),
          },
        )}`,
        `- ${i18n(
          '**Gas Executed**: ${gas} MGas • **Blobs Verified**: ${blobs}',
          {
            gas: session.totalMGas.toLocaleString('en-US', {
              maximumFractionDigits: 1,
            }),
            blobs: num(session.blobsValidated),
          },
        )}`,
      )
      if (speedBits.length > 0)
        md.push(
          `- ${i18n('**Execution Speed**: ${speeds}', { speeds: speedBits.join(' • ') })}`,
        )
    }

    const tableLines = [
      `${pad(i18n('Block'), 11)} ${pad(i18n('Age'), 7)} ${pad(i18n('Txs'), 6)} ${pad(i18n('Full'), 6)} ${pad(i18n('Base Fee'), 12)} ${pad(i18n('Blobs'), 6)} ${pad(i18n('Burned ETH'), 14)} ${i18n('Builder')}`,
      '-'.repeat(84),
      ...blocks.map(
        (b) =>
          `${pad(num(b.number), 11)} ${pad(formatAgeShort(nowSec - b.timestamp), 7)} ${pad(String(b.txCount), 6)} ${pad(b.gasLimit > 0n ? `${Math.round(fullness(b) * 100)}%` : '—', 6)} ${pad(formatGwei(b.baseFeePerGas), 12)} ${pad(String(b.blobs), 6)} ${pad(formatEth(b.burnedWei), 14)} ${b.builder}`,
      ),
    ]

    const nodeInfo = asObject(nodeInfoRaw)
    const clientName =
      typeof nodeInfo?.name === 'string' && nodeInfo.name.length > 0
        ? nodeInfo.name
        : null

    return {
      version: '1',
      title: i18n('Ethereum Pulse'),
      message: md.join('\n'),
      result: {
        type: 'group',
        value: [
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
          ...(clientName
            ? [
                {
                  type: 'single' as const,
                  name: i18n('Client Identity'),
                  description: null,
                  value: clientName,
                  copyable: true,
                  qr: false,
                  masked: false,
                  launchable: false,
                },
              ]
            : []),
        ],
      },
    }
  },
)
