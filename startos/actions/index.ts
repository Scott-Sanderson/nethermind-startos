import { sdk } from '../sdk'
import { configure } from './configure'
import { connectedPeers } from './connected-peers'
import { ethereumPulse } from './ethereum-pulse'
import { rotateWalletRpcToken, showWalletRpc } from './wallet-rpc'

export const actions = sdk.Actions.of()
  .addAction(configure)
  .addAction(showWalletRpc)
  .addAction(rotateWalletRpcToken)
  .addAction(connectedPeers)
  .addAction(ethereumPulse)
