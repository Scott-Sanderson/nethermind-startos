import { sdk } from '../sdk'
import { configure } from './configure'
import { connectedPeers } from './connected-peers'
import { ethereumPulse } from './ethereum-pulse'

export const actions = sdk.Actions.of()
  .addAction(configure)
  .addAction(connectedPeers)
  .addAction(ethereumPulse)
