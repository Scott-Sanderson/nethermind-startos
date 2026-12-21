import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { configure } from '../actions/configure'
import { walletRpc } from '../actions/wallet-rpc'
import { i18n } from '../i18n'
import { generateWalletRpcToken, storageReady } from '../utils'

export const seed = sdk.setupOnInit(async (effects, kind) => {
  // A backup holds the settings but never the chain, so a restored node that
  // is seen syncing reports its sync again.
  await storeJson.merge(
    effects,
    kind === 'restore' ? { fullySynced: false } : {},
  )

  const stored = await storeJson.read().once()
  const updates: { jwtSecret?: string; walletRpcToken?: string } = {}
  const jwtSecret = stored?.jwtSecret || randomBytes(32).toString('hex')
  if (!stored?.jwtSecret) updates.jwtSecret = jwtSecret
  if (!stored?.walletRpcToken) updates.walletRpcToken = generateWalletRpcToken()
  if (Object.keys(updates).length > 0) {
    await storeJson.merge(effects, updates)
  }
  await writeFile(sdk.volumes['engine-auth'].subpath('jwt.hex'), jwtSecret, {
    mode: 0o644,
  })
})

export const watchStorage = sdk.setupOnInit(async (effects) => {
  const store = await storeJson.read().const(effects)
  const grants = await sdk.getSharedVolumes(effects).const()
  if (storageReady(store?.storage, grants) && store?.memoryProfile)
    await sdk.action.clearTask(effects, 'nethermind:configure')
  else
    await sdk.action.createOwnTask(effects, configure, 'critical', {
      reason: i18n(
        'Choose writable blockchain storage (2 TB+ SSD recommended) and a memory profile before starting Nethermind. 32 GB of RAM is the recommended minimum for Ethereum Mainnet (64 GB if you run other heavy services); review the RAM warning in Settings.',
      ),
    })
})

// The Interfaces page shows Wallet RPC addresses that cannot work without the
// token, so point at the action that returns the whole URL. StartOS drops a
// task when its action runs, so raising it on every init would bring it back
// after each update: the store remembers that it has been offered.
//
// An install and a restore offer it whatever the store says. Both begin with
// StartOS's default addresses, so the whole URL may have changed, and a backup
// keeps the flag but not a task that was still waiting when it was taken.
export const offerWalletUrl = sdk.setupOnInit(async (effects, kind) => {
  const fresh = kind === 'install' || kind === 'restore'
  if (!fresh && (await storeJson.read((s) => s.walletUrlOffered).once())) return
  await sdk.action.createOwnTask(effects, walletRpc, 'optional', {
    reason: i18n(
      'To connect MetaMask, Rabby or another wallet to your node, get the full URL here. The addresses on the Interfaces page do not work without your token.',
    ),
  })
  await storeJson.merge(effects, { walletUrlOffered: true })
})
