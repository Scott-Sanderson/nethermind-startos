import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  WALLET_RPC_HOST_ID,
  WALLET_RPC_PORT,
  generateWalletRpcToken,
} from '../utils'

const { InputSpec, Value } = sdk

const inputSpec = InputSpec.of({
  rotate: Value.toggle({
    name: i18n('Generate a new token'),
    description: i18n(
      'Replace the token. Every wallet using the current URL stops working until you give it a new one.',
    ),
    default: false,
  }),
})

export const walletRpc = sdk.Action.withInput(
  'wallet-rpc',
  async () => ({
    name: i18n('Wallet RPC URL'),
    description: i18n(
      'Show the full URL, token included, to paste into MetaMask, Rabby or another Ethereum wallet. You can also generate a new token here.',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Wallet'),
    visibility: 'enabled',
    access: 'user',
  }),
  inputSpec,
  async () => null,
  async ({ effects, input }) => {
    const address = (await sdk.host.getOwn(effects, WALLET_RPC_HOST_ID).once())
      ?.bindings[WALLET_RPC_PORT]?.interfaces[WALLET_RPC_HOST_ID]?.addressInfo
      .nonLocal
    const rank = (h: { metadata: { kind: string }; hostname: string }) =>
      h.metadata.kind === 'public-domain'
        ? 0
        : h.hostname.endsWith('.local')
          ? 1
          : h.metadata.kind === 'ipv4'
            ? 2
            : 3
    const bases = address
      ? [
          ...new Set(
            address
              .format('hostname-info')
              .filter((h) => h.ssl)
              .sort((a, b) => rank(a) - rank(b))
              .map((h) => new URL(address.toUrl(h)).origin),
          ),
        ]
      : []

    const hasHttpsAddress = bases.length > 0
    let token = ''
    // Revocation must not require re-enabling a disabled address.
    if (input.rotate || hasHttpsAddress) {
      await storeJson.update(effects, (current) => {
        const store = current ?? storeJson.validate({})
        token =
          (!input.rotate && store.walletRpcToken) || generateWalletRpcToken()
        return token === store.walletRpcToken
          ? null
          : { ...store, walletRpcToken: token }
      })
    }

    if (!hasHttpsAddress) {
      const instructions = i18n(
        'No HTTPS address is enabled on Wallet RPC. Enable one under Interfaces → Wallet RPC (needs token), then run this action again.',
      )
      return {
        version: '1',
        title: i18n('Wallet RPC URL'),
        message: input.rotate
          ? [
              i18n(
                'Wallet RPC token replaced. Previously copied URLs no longer work.',
              ),
              instructions,
            ].join('\n\n')
          : instructions,
        result: null,
      }
    }

    return {
      version: '1',
      title: i18n('Wallet RPC URL'),
      message: i18n(
        'Copy one of the URLs below into your wallet as a custom Ethereum Mainnet network (Chain ID **1**, currency **ETH**). Each URL reaches the same node at a different address: use one that the device running your wallet can reach. Treat the URL as a secret — anyone with it can query your node and broadcast signed transactions.',
      ),
      result: {
        type: 'group',
        value: bases.map((base) => ({
          type: 'single',
          name: new URL(base).host,
          description: i18n(
            'Paste into your wallet as a custom Ethereum Mainnet RPC URL (requires trusting your StartOS root CA for local addresses).',
          ),
          value: `${base}/${token}`,
          masked: true,
          copyable: true,
          qr: true,
          launchable: false,
        })),
      },
    }
  },
)
