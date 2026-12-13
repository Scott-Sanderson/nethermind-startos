import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  DEFAULT_P2P_PORT,
  adminRpcPort,
  asObject,
  codeFence,
  pad,
  rpc,
} from '../utils'
import {
  formatPeerProtocol,
  parseClientInfo,
  parsePeerAddress,
  renderBar,
} from '../explorer'

export const connectedPeers = sdk.Action.withoutInput(
  'connected-peers',
  async () => ({
    name: i18n('Connected Peers'),
    description: i18n(
      'Explore your live Ethereum peers: client diversity chart, inbound and outbound counts, protocols, and a per-peer table, read only from your own node.',
    ),
    warning: null,
    allowedStatuses: 'only-running',
    group: i18n('Explorer'),
    visibility: 'enabled',
  }),
  async () => {
    const store = await storeJson.read().once()
    const maxPeers = String(store?.executionPeers ?? 50)
    const adminPort = adminRpcPort(store?.executionPort ?? DEFAULT_P2P_PORT)

    let rawPeers: unknown
    let nodeInfo: Record<string, unknown> | null = null
    try {
      const [peersRes, infoRes] = await Promise.all([
        rpc('admin_peers', [true], adminPort),
        rpc('admin_nodeInfo', [], adminPort).catch(() => null),
      ])
      rawPeers = peersRes
      nodeInfo = asObject(infoRes)
    } catch {
      return {
        version: '1',
        title: i18n('Connected Peers'),
        message: i18n(
          'Nethermind admin RPC is not ready yet. Wait for Engine API to report ready and try again.',
        ),
        result: null,
      }
    }

    if (!Array.isArray(rawPeers) || rawPeers.length === 0) {
      return {
        version: '1',
        title: i18n('Connected Peers'),
        message: i18n(
          'No peers are connected yet (0 / ${max}). Give Nethermind a moment to discover peers on the Ethereum network.',
          { max: maxPeers },
        ),
        result: null,
      }
    }

    const unknown = i18n('Unknown')
    const rows = rawPeers
      .map((entry) => {
        const obj = asObject(entry)
        const net = asObject(obj?.network)
        const { family, version, osArch } = parseClientInfo(obj?.name)
        const name = family === 'Unknown' ? unknown : family
        const protocol = formatPeerProtocol(obj?.protocols, obj?.caps)
        return {
          family: name,
          client: version !== '—' ? `${name} ${version}` : name,
          osArch,
          inbound: Boolean(net?.inbound),
          protocol,
          hasSnap: protocol.includes('+snap'),
          address: parsePeerAddress(net?.remoteAddress, obj?.enode),
        }
      })
      .sort((a, b) =>
        a.inbound !== b.inbound
          ? a.inbound
            ? -1
            : 1
          : a.client.localeCompare(b.client),
      )

    const total = rows.length
    const inboundCount = rows.filter((r) => r.inbound).length
    const outboundCount = total - inboundCount
    const snapCount = rows.filter((r) => r.hasSnap).length

    const clientCounts = new Map<string, number>()
    for (const r of rows)
      clientCounts.set(r.family, (clientCounts.get(r.family) ?? 0) + 1)
    const sortedClients = [...clientCounts.entries()].sort((a, b) => {
      if (a[0] === unknown && b[0] !== unknown) return 1
      if (b[0] === unknown && a[0] !== unknown) return -1
      return b[1] - a[1] || a[0].localeCompare(b[0])
    })
    const distinctKnownClients = sortedClients.filter(
      ([name]) => name !== unknown,
    ).length

    const md = [
      i18n(
        '🌐 Connected to **${total} / ${max} peers** (⬇️ ${inbound} inbound • ⬆️ ${outbound} outbound)',
        {
          total: String(total),
          max: maxPeers,
          inbound: String(inboundCount),
          outbound: String(outboundCount),
        },
      ),
    ]

    if (inboundCount > outboundCount && inboundCount >= 10) {
      md.push(
        i18n(
          '🏅 **Community Helper** — Giving back more inbound slots (${inbound}) than outbound (${outbound}) to keep Ethereum resilient!',
          { inbound: String(inboundCount), outbound: String(outboundCount) },
        ),
      )
    } else if (inboundCount > 0) {
      md.push(
        i18n(
          '🤝 **Inbound Peer Helper** — Accepting ${inbound} inbound peer(s) on the Ethereum network.',
          { inbound: String(inboundCount) },
        ),
      )
    } else {
      md.push(
        i18n(
          '📡 **Outbound Only** — Enable a public IP on **Peer Network** to accept inbound peers and help decentralize the network.',
        ),
      )
    }

    if (snapCount > 0)
      md.push(
        i18n('⚡ Snap Sync capable: **${snap}/${total}**', {
          snap: String(snapCount),
          total: String(total),
        }),
      )

    const clientLines = sortedClients.map(
      ([family, count]) =>
        `${pad(family, 12)} ${renderBar(count / total, 16)} ${String(Math.round((count / total) * 100)).padStart(3)}% (${count})`,
    )
    const fence = codeFence(clientLines)
    md.push(
      '',
      `**${i18n('Client Diversity (${count} distinct clients)', { count: String(distinctKnownClients) })}**`,
      fence,
      ...clientLines,
      fence,
      `_${i18n('Running Nethermind strengthens Ethereum’s execution client diversity.')}_`,
    )

    const tableLines = [
      `${pad(i18n('Client & Version'), 22)} ${pad(i18n('OS / Arch'), 13)} ${pad(i18n('Direction'), 9)} ${pad(i18n('Protocol'), 13)} ${i18n('IP:Port')}`,
      '-'.repeat(84),
      ...rows.map(
        (r) =>
          `${pad(r.client, 22)} ${pad(r.osArch, 13)} ${pad(r.inbound ? i18n('In') : i18n('Out'), 9)} ${pad(r.protocol, 13)} ${r.address}`,
      ),
    ]

    const enode =
      typeof nodeInfo?.enode === 'string' && nodeInfo.enode.length > 0
        ? nodeInfo.enode
        : null

    return {
      version: '1',
      title: i18n('Connected Peers'),
      message: md.join('\n'),
      result: {
        type: 'group',
        value: [
          {
            type: 'multiline',
            name: i18n('Connected Peers (${count})', { count: String(total) }),
            description: i18n(
              'Client version, OS/arch, direction, protocol, and endpoint of each peer.',
            ),
            value: tableLines.join('\n'),
            copyable: true,
            qr: false,
            masked: false,
            filename: 'nethermind-peers.txt',
          },
          ...(enode
            ? [
                {
                  type: 'single' as const,
                  name: i18n('Your Node Enode'),
                  description: i18n(
                    'Share this enode URI if you want another Ethereum node to peer directly with yours.',
                  ),
                  value: enode,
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
