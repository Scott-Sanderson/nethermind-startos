import { sdk } from './sdk'
import { i18n } from './i18n'
import { storeJson } from './fileModels/store.json'
import {
  DEFAULT_P2P_PORT,
  ENGINE_API_PORT,
  ENGINE_HOST_ID,
  PEER_HOST_ID,
  WALLET_RPC_HOST_ID,
  WALLET_RPC_PORT,
} from './utils'

export const setInterfaces = sdk.setupInterfaces(async ({ effects }) => {
  const executionPort =
    (await storeJson
      .read(
        (s) => s.executionPort,
        (prev, next) => next === null || prev === next,
      )
      .const(effects)) ?? DEFAULT_P2P_PORT

  const engineHost = sdk.MultiHost.of(effects, ENGINE_HOST_ID)
  await engineHost.bindPort(ENGINE_API_PORT, {
    protocol: null,
    transport: ['tcp'],
    preferredExternalPort: ENGINE_API_PORT,
    addSsl: null,
    secure: { ssl: false },
  })

  const rpcHost = sdk.MultiHost.of(effects, WALLET_RPC_HOST_ID)
  const rpcOrigin = await rpcHost.bindPort(WALLET_RPC_PORT, {
    protocol: 'http',
    preferredExternalPort: WALLET_RPC_PORT,
    proxy: { addXForwardedHeaders: true },
  })
  const rpc = sdk.createInterface(effects, {
    id: WALLET_RPC_HOST_ID,
    name: i18n('Wallet RPC (needs token)'),
    description: i18n(
      'These addresses are incomplete without your token. To connect MetaMask, Rabby or another wallet, copy the full URL from Actions → Wallet RPC URL.',
    ),
    type: 'api',
    masked: false,
    schemeOverride: null,
    username: null,
    // The token cannot be exported: every installed service can read an
    // interface. The page that lists these addresses shows no description, so
    // each address ends in a placeholder that says where the token comes from.
    // That page cuts an address to one line, and a window narrower than about
    // 1400 px loses the placeholder, so the name above says it too: the name is
    // the page's title, and it was shown whole at every window width tried.
    path: `/${i18n('token-from-Actions-Wallet-RPC-URL')}`,
    query: {},
  })

  const executionHost = sdk.MultiHost.of(effects, PEER_HOST_ID)
  const executionOrigin = await executionHost.bindPort(executionPort, {
    protocol: null,
    transport: ['tcp', 'udp'],
    preferredExternalPort: executionPort,
    addSsl: null,
    secure: { ssl: false },
  })
  const execution = sdk.createInterface(effects, {
    id: PEER_HOST_ID,
    name: i18n('Peer Network'),
    description: i18n('Execution peer TCP and discovery UDP.'),
    type: 'p2p',
    masked: false,
    schemeOverride: null,
    username: null,
    path: '',
    query: {},
  })

  return [
    await rpcOrigin.export([rpc]),
    await executionOrigin.export([execution]),
  ]
})
