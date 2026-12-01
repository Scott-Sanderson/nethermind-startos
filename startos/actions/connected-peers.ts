import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import { asObject } from '../utils'
import {
  countryCodeToFlag,
  formatPeerProtocol,
  localRpc,
  lookupPeerGeo,
  parseClientInfo,
  parsePeerAddress,
  renderBar,
} from '../explorer'

type PeerRow = {
  flag: string
  country: string
  countryCode: string
  city: string
  hosting: boolean | null
  client: string
  family: string
  osArch: string
  inbound: boolean
  protocol: string
  hasSnap: boolean
  address: string
}

function pad(text: string, width: number): string {
  return text.length >= width
    ? text.slice(0, width)
    : text + ' '.repeat(width - text.length)
}

export const connectedPeers = sdk.Action.withoutInput(
  'connected-peers',
  async () => ({
    name: i18n('Connected Peers'),
    description: i18n(
      'Explore your live Ethereum peers with country flags, client diversity chart, community helper badge, protocols, and datacenter vs. residential breakdown (uses an on-demand GeoIP lookup when run).',
    ),
    warning: null,
    allowedStatuses: 'only-running',
    group: i18n('Explorer'),
    visibility: 'enabled',
  }),
  async () => {
    const store = await storeJson.read().once()
    const executionPort = store?.executionPort ?? 30303
    const maxPeers = store?.executionPeers ?? 50
    const adminPort = executionPort === 8546 ? 8547 : 8546

    let rawPeers: unknown
    let nodeInfo: Record<string, unknown> | null = null
    try {
      const [peersRes, infoRes] = await Promise.all([
        localRpc('admin_peers', [true], adminPort),
        localRpc('admin_nodeInfo', [], adminPort).catch(() => null),
      ])
      rawPeers = peersRes
      nodeInfo = asObject(infoRes)
    } catch {
      return {
        version: '1',
        title: i18n('Connected Peers'),
        message: i18n(
          'Nethermind admin RPC is not ready yet. Wait for Execution RPC to report ready and try again.',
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
          { max: String(maxPeers) },
        ),
        result: null,
      }
    }

    const parsedBase = rawPeers.map((entry) => {
      const obj = asObject(entry)
      const net = asObject(obj?.network)
      const addr = parsePeerAddress(net?.remoteAddress, obj?.enode)
      const clientInfo = parseClientInfo(obj?.name)
      const protocol = formatPeerProtocol(obj?.protocols, obj?.caps)
      const inbound = Boolean(net?.inbound)
      return {
        addr,
        clientInfo,
        protocol,
        hasSnap: protocol.includes('+snap'),
        inbound,
      }
    })

    const geoLookup = await lookupPeerGeo(parsedBase.map((p) => p.addr.ip))

    const rows: PeerRow[] = parsedBase.map((p) => {
      const geo = geoLookup.results.get(p.addr.ip)
      const flag = countryCodeToFlag(geo?.countryCode)
      const clientStr =
        p.clientInfo.version !== '—'
          ? `${p.clientInfo.family} ${p.clientInfo.version}`
          : p.clientInfo.family
      return {
        flag,
        country: geo?.country || 'Unknown',
        countryCode: geo?.countryCode || '',
        city: geo?.city || '',
        hosting: geo ? geo.hosting : null,
        client: clientStr,
        family: p.clientInfo.family,
        osArch: p.clientInfo.osArch,
        inbound: p.inbound,
        protocol: p.protocol,
        hasSnap: p.hasSnap,
        address: p.addr.display,
      }
    })

    // Sort: Inbound first, then Country, then Client family.
    rows.sort((a, b) => {
      if (a.inbound !== b.inbound) return a.inbound ? -1 : 1
      if (a.country !== b.country) return a.country.localeCompare(b.country)
      return a.client.localeCompare(b.client)
    })

    const total = rows.length
    const inboundCount = rows.filter((r) => r.inbound).length
    const outboundCount = total - inboundCount
    const snapCount = rows.filter((r) => r.hasSnap).length

    // Country distribution
    const countryCounts = new Map<
      string,
      { flag: string; name: string; count: number }
    >()
    let datacenterCount = 0
    let residentialCount = 0
    for (const r of rows) {
      if (r.countryCode) {
        const prev = countryCounts.get(r.countryCode)
        if (prev) prev.count++
        else
          countryCounts.set(r.countryCode, {
            flag: r.flag,
            name: r.country,
            count: 1,
          })
      }
      if (r.hosting === true) datacenterCount++
      else if (r.hosting === false) residentialCount++
    }
    const sortedCountries = [...countryCounts.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    )

    // Client diversity distribution
    const clientCounts = new Map<string, number>()
    for (const r of rows) {
      clientCounts.set(r.family, (clientCounts.get(r.family) ?? 0) + 1)
    }
    const sortedClients = [...clientCounts.entries()].sort((a, b) => {
      if (a[0] === 'Unknown' && b[0] !== 'Unknown') return 1
      if (b[0] === 'Unknown' && a[0] !== 'Unknown') return -1
      return b[1] - a[1] || a[0].localeCompare(b[0])
    })
    const distinctKnownClients = sortedClients.filter(
      ([name]) => name !== 'Unknown',
    ).length

    // Build rich Markdown summary message
    const md: string[] = []

    if (sortedCountries.length > 0) {
      md.push(
        i18n(
          '🌍 Connected to **${total} / ${max} peers** across **${countries} countries** (⬇️ ${inbound} inbound • ⬆️ ${outbound} outbound)',
          {
            total: String(total),
            max: String(maxPeers),
            countries: String(sortedCountries.length),
            inbound: String(inboundCount),
            outbound: String(outboundCount),
          },
        ),
      )
    } else {
      md.push(
        i18n(
          '🌐 Connected to **${total} / ${max} peers** (⬇️ ${inbound} inbound • ⬆️ ${outbound} outbound)',
          {
            total: String(total),
            max: String(maxPeers),
            inbound: String(inboundCount),
            outbound: String(outboundCount),
          },
        ),
      )
    }

    // Community Helper Badge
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
          '📡 **Outbound Only** — Enable a public IP on **Execution Peers** to accept inbound peers and help decentralize the network.',
        ),
      )
    }

    const hostBits: string[] = []
    if (datacenterCount + residentialCount > 0) {
      hostBits.push(
        i18n('🏠 Residential/ISP: **${home}** • ☁️ Datacenter: **${cloud}**', {
          home: String(residentialCount),
          cloud: String(datacenterCount),
        }),
      )
    }
    if (snapCount > 0) {
      hostBits.push(
        i18n('⚡ Snap Sync capable: **${snap}/${total}**', {
          snap: String(snapCount),
          total: String(total),
        }),
      )
    }
    if (hostBits.length > 0) md.push(hostBits.join(' • '))

    // Top Countries
    if (sortedCountries.length > 0) {
      const top = sortedCountries
        .slice(0, 8)
        .map((c) => `${c.flag} ${c.name} (${c.count})`)
        .join(' • ')
      const extra =
        sortedCountries.length > 8
          ? ` • +${sortedCountries.length - 8} more`
          : ''
      md.push('', `**${i18n('Top Countries')}**`, `${top}${extra}`)
    } else if (!geoLookup.available) {
      md.push(
        '',
        `_${i18n('GeoIP lookup was unavailable (offline or rate-limited); showing peers without country flags.')}_`,
      )
    }

    // Client Diversity Bar Chart
    const barLines = sortedClients.map(([family, count]) => {
      const pct = Math.round((count / total) * 100)
      return `${pad(family, 12)} ${renderBar(count / total, 16)} ${String(pct).padStart(3)}% (${count})`
    })
    md.push(
      '',
      `**${i18n('Client Diversity')}** (${i18n('${count} distinct clients', { count: String(distinctKnownClients) })})`,
      '```',
      ...barLines,
      '```',
      `_${i18n('Running Nethermind strengthens Ethereum’s execution client diversity.')}_`,
    )

    // Aligned Per-Peer Table (multiline box)
    const tableLines: string[] = [
      `${pad('Location', 24)} ${pad('Client & Version', 22)} ${pad('OS / Arch', 13)} ${pad('Dir', 4)} ${pad('Protocol', 13)} ${pad('Type', 5)} IP:Port`,
      '-'.repeat(106),
    ]
    for (const r of rows) {
      const locText = r.countryCode
        ? r.city
          ? `${r.countryCode} ${r.city}`
          : `${r.countryCode} ${r.country}`
        : 'Unknown'
      const locCell = `${r.flag} ${pad(locText, 21)}`
      const dirCell = r.inbound ? 'In' : 'Out'
      const typeCell = r.hosting === null ? '—' : r.hosting ? 'Cloud' : 'Home'
      tableLines.push(
        `${locCell} ${pad(r.client, 22)} ${pad(r.osArch, 13)} ${pad(dirCell, 4)} ${pad(r.protocol, 13)} ${pad(typeCell, 5)} ${r.address}`,
      )
    }

    const resultMembers: Array<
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
        name: i18n('Connected Peers (${count})', { count: String(total) }),
        description: i18n(
          'Flag, location, client version, OS/arch, direction, protocol, host type, and endpoint.',
        ),
        value: tableLines.join('\n'),
        copyable: true,
        qr: false,
        masked: false,
        filename: 'nethermind-peers.txt',
      },
    ]

    if (typeof nodeInfo?.enode === 'string' && nodeInfo.enode.length > 0) {
      resultMembers.push({
        type: 'single',
        name: i18n('Your Node Enode'),
        description: i18n(
          'Share this enode URI if you want another Ethereum node to peer directly with yours.',
        ),
        value: nodeInfo.enode,
        copyable: true,
        qr: false,
        masked: false,
        launchable: false,
      })
    }

    return {
      version: '1',
      title: i18n('Connected Peers'),
      message: md.join('\n'),
      result: {
        type: 'group',
        value: resultMembers,
      },
    }
  },
)
