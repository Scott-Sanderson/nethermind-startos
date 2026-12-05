import { randomBytes } from 'node:crypto'
import { T } from '@start9labs/start-sdk'
import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import { WALLET_RPC_HOST_ID, WALLET_RPC_PORT } from '../utils'

async function buildWalletRpcResult(
  effects: T.Effects,
  token: string,
  title: string,
  message: string,
) {
  const host = await sdk.host.getOwn(effects, WALLET_RPC_HOST_ID).once()
  const iface = host?.bindings[WALLET_RPC_PORT]?.interfaces[WALLET_RPC_HOST_ID]
  const address = iface?.addressInfo.nonLocal
  const hostnames = address?.format('hostname-info') ?? []

  const rank = (h: (typeof hostnames)[number]) => {
    const schemeRank = h.ssl ? 0 : 10
    const kindRank =
      h.metadata.kind === 'public-domain'
        ? 0
        : h.hostname.endsWith('.local')
          ? 1
          : h.metadata.kind === 'ipv4'
            ? 2
            : 3
    return schemeRank + kindRank
  }

  const seen = new Set<string>()
  const entries: T.ActionResultMember[] = []
  for (const h of [...hostnames].sort((a, b) => rank(a) - rank(b))) {
    const baseUrl = address!.toUrl(h).replace(/\/+$/, '')
    const fullUrl = `${baseUrl}/${token}`
    if (seen.has(fullUrl)) continue
    seen.add(fullUrl)
    const scheme = h.ssl ? 'HTTPS' : 'HTTP'
    entries.push({
      type: 'single',
      name: `${scheme} — ${h.hostname}`,
      description: h.ssl
        ? i18n(
            'Paste into your wallet as a custom Ethereum Mainnet RPC URL (requires trusting your StartOS root CA for local addresses).',
          )
        : i18n(
            'Plaintext HTTP RPC URL for clients on a trusted local network that cannot trust the StartOS root CA.',
          ),
      value: fullUrl,
      masked: true,
      copyable: true,
      qr: true,
      launchable: false,
    })
  }

  if (entries.length === 0) {
    return {
      version: '1' as const,
      title,
      message: i18n(
        'No external addresses are currently enabled on Wallet RPC. Enable an address under Interfaces → Wallet RPC, then append `/<token>` to it.',
      ),
      result: {
        type: 'single' as const,
        value: token,
        masked: true,
        copyable: true,
        qr: true,
        launchable: false,
      },
    }
  }

  return {
    version: '1' as const,
    title,
    message,
    result: {
      type: 'group' as const,
      value: entries,
    },
  }
}

export const showWalletRpc = sdk.Action.withoutInput(
  'show-wallet-rpc',
  async () => ({
    name: i18n('Show Wallet RPC URL'),
    description: i18n(
      'Display the authenticated Wallet RPC connection URLs to paste into Ethereum wallets (MetaMask, Rabby, Frame, Rainbow, Foundry, and mobile wallets).',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Wallet RPC'),
    visibility: 'enabled',
  }),
  async ({ effects }) => {
    let token = await storeJson.read((s) => s.walletRpcToken).once()
    if (!token) {
      token = randomBytes(32).toString('hex')
      await storeJson.merge(effects, { walletRpcToken: token })
    }
    return buildWalletRpcResult(
      effects,
      token,
      i18n('Wallet RPC URL'),
      i18n(
        'Copy one of the URLs below into your wallet as a custom Ethereum Mainnet network (Chain ID **1**, currency **ETH**). Treat the URL as a secret — anyone with it can query your node and broadcast signed transactions.',
      ),
    )
  },
)

export const rotateWalletRpcToken = sdk.Action.withoutInput(
  'rotate-wallet-rpc-token',
  async () => ({
    name: i18n('Rotate Wallet RPC Token'),
    description: i18n(
      'Generate a new random Wallet RPC access token immediately without restarting Nethermind.',
    ),
    warning: i18n(
      'This immediately invalidates your current Wallet RPC URL and disconnects any wallets or apps using it. Nethermind does not restart.',
    ),
    allowedStatuses: 'any',
    group: i18n('Wallet RPC'),
    visibility: 'enabled',
  }),
  async ({ effects }) => {
    const token = randomBytes(32).toString('hex')
    await storeJson.merge(effects, { walletRpcToken: token })
    return buildWalletRpcResult(
      effects,
      token,
      i18n('Wallet RPC Token Rotated'),
      i18n(
        'Your previous Wallet RPC URL is now invalid. Update your wallets with one of the new URLs below (Chain ID **1**, currency **ETH**).',
      ),
    )
  },
)
