import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { configure } from '../actions/configure'
import { i18n } from '../i18n'
import { generateWalletRpcToken, storageReady } from '../utils'

export const seed = sdk.setupOnInit(async (effects, kind) => {
  // A backup holds the settings but never the chain, so a restored node reports its sync again.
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
