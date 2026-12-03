import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { configure } from '../actions/configure'
import { i18n } from '../i18n'
import { storageReady } from '../utils'

export const seed = sdk.setupOnInit(async (effects) => {
  await storeJson.merge(effects, {})

  const stored = await storeJson.read().once()
  const updates: { jwtSecret?: string; memoryProfile?: 'shared' } = {}
  const secret = stored?.jwtSecret || randomBytes(32).toString('hex')
  if (!stored?.jwtSecret) updates.jwtSecret = secret
  // Seamless upgrade for already-configured installs: default to the safe
  // Shared Server memory profile (and migrate legacy 'low-ram' to 'shared')
  // without interrupting a running node. Fresh installs leave memoryProfile
  // null so the critical Settings task requires choosing both storage & memory.
  if (
    (stored?.storage && !stored.memoryProfile) ||
    stored?.memoryProfile === 'low-ram'
  ) {
    updates.memoryProfile = 'shared'
  }
  if (Object.keys(updates).length > 0) {
    await storeJson.merge(effects, updates)
  }
  await writeFile(sdk.volumes['engine-auth'].subpath('jwt.hex'), secret, {
    mode: 0o644,
  })
})

export const watchStorage = sdk.setupOnInit(async (effects) => {
  const store = await storeJson.read().const(effects)
  const grants = await sdk.getSharedVolumes(effects).const()
  if (!storageReady(store?.storage, grants) || !store?.memoryProfile)
    await sdk.action.createOwnTask(effects, configure, 'critical', {
      reason: i18n(
        'Choose writable blockchain storage (2 TB+ SSD recommended) and a memory profile before starting Nethermind. Ethereum Mainnet requires 32 GB+ RAM (64 GB preferred); review the RAM warning in Settings.',
      ),
    })
})
