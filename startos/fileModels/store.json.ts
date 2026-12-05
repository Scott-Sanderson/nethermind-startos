import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'
import { DEFAULT_P2P_PORT } from '../utils'
export const storeJson = FileHelper.json(
  { base: sdk.volumes.config, subpath: 'store.json' },
  z.looseObject({
    storage: z.string().nullable().catch(null),
    memoryProfile: z.enum(['shared', 'dedicated']).nullable().catch(null),
    history: z.enum(['rolling', 'post-merge', 'full']).catch('rolling'),
    executionPort: z
      .number()
      .int()
      .min(1025)
      .max(65535)
      .catch(DEFAULT_P2P_PORT),
    executionPeers: z.number().int().min(1).max(200).catch(50),
    fullySynced: z.boolean().catch(false),
    jwtSecret: z.string().nullable().catch(null),
    walletRpcToken: z.string().nullable().catch(null),
  }),
)
