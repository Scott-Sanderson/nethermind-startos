import { totalmem } from 'node:os'
import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  DEFAULT_P2P_PORT,
  ENGINE_API_PORT,
  FULL_HISTORY_MIN_BYTES,
  LOCAL_STORAGE_ID,
  PEER_HOST_ID,
  POST_MERGE_MIN_BYTES,
  ROLLING_MIN_BYTES,
  WALLET_RPC_PORT,
  effectiveMemoryProfile,
  formatStorageSize,
  isHighRam,
  isPreferredRam,
  localDiskUsage,
  sharedStorageSelectionIssue,
} from '../utils'

const { InputSpec, Value } = sdk
const unset = '__choose__'
const minimumHistoryBytes = {
  full: FULL_HISTORY_MIN_BYTES,
  'post-merge': POST_MERGE_MIN_BYTES,
  rolling: ROLLING_MIN_BYTES,
}

const recommendedProfile = () =>
  isHighRam() && isPreferredRam() ? 'dedicated' : 'shared'

const inputSpec = InputSpec.of({
  storage: Value.dynamicSelect(async ({ effects }) => {
    const [grants, disk] = await Promise.all([
      sdk.getSharedVolumes(effects).once(),
      localDiskUsage(),
    ])
    const writableGrants = grants.filter((v) => !v.readonly)
    const localLabel = disk
      ? i18n('StartOS data drive (${free} free / ${total})', {
          free: formatStorageSize(disk.available),
          total: formatStorageSize(disk.total),
        })
      : i18n('StartOS data drive')
    const values: Record<string, string> = {
      [unset]: i18n('Choose storage'),
      [LOCAL_STORAGE_ID]: localLabel,
    }
    const selected = await storeJson.read((s) => s.storage).once()
    // StartOS maps labels back to volume IDs.
    const unusable: string[] = []
    for (const grant of writableGrants) {
      values[grant.id] = grant.name
      if (
        grant.id !== selected &&
        sharedStorageSelectionIssue(grant, selected)
      )
        unusable.push(grant.id)
    }
    if (selected && selected !== LOCAL_STORAGE_ID && !values[selected])
      values[selected] = i18n('Previously selected volume is unavailable')
    return {
      name: i18n('Blockchain storage'),
      description: i18n(
        'Grant read/write access to a shared volume in System Shared Volumes before selecting it. Network volumes and volumes that are currently unavailable are greyed out: blockchain data needs a local disk. Mainnet rolling expiry needs at least 750 GiB free (2 TB+ SSD recommended for chain growth and consensus). Changing storage does not move existing data.',
      ),
      warning: null,
      default: unset,
      values,
      disabled: unusable.length ? unusable : false,
    }
  }),

  memoryProfile: Value.dynamicSelect(async () => {
    const highRam = isHighRam()
    const preferredRam = isPreferredRam()
    const values: Record<string, string> = {
      shared: preferredRam
        ? i18n('Shared Server (~12–16 GiB)')
        : i18n('Shared Server (~12–16 GiB, Recommended)'),
    }
    if (highRam) {
      values.dedicated = preferredRam
        ? i18n('Dedicated Node (~20–24+ GiB, Recommended)')
        : i18n('Dedicated Node (~20–24+ GiB)')
    }
    return {
      name: i18n('Memory profile'),
      description: i18n(
        'Estimated total RAM for Ethereum (Nethermind + consensus). Shared Server leaves room for other services and is recommended when StartOS reports less than 48 GiB of RAM to the service (a 32 GB server). Dedicated Node uses larger caches for faster sync and RPC and is recommended at 48 GiB or more (a 64 GB server).',
      ),
      warning: !highRam
        ? i18n(
            'Dedicated Node is hidden when StartOS reports less than 24 GiB of RAM to the service, to prevent out-of-memory crashes.',
          )
        : preferredRam
          ? null
          : i18n(
              'This server has ~${total} RAM and runs without swap. Ethereum Mainnet (Nethermind + a consensus client such as Nimbus) uses ~12–16 GiB combined in Shared Server mode and requires a fast 2 TB+ SSD. 32 GB of RAM is the recommended minimum; 64 GB if you also run Bitcoin, Mempool, or other heavy services. Choose Shared Server if you run other services alongside Ethereum.',
              { total: formatStorageSize(totalmem() + 1024 ** 3) },
            ),
      default: recommendedProfile(),
      values,
      disabled: false,
    }
  }),

  history: Value.select({
    name: i18n('Execution history'),
    description: i18n(
      'Rolling keeps approximately five months of blocks and receipts (750 GiB+ recommended). Post-Merge keeps history since the Merge (1.3 TiB+). Full retains all block history (1.8 TiB+). Switching to more history may require a fresh sync.',
    ),
    default: 'rolling',
    values: {
      rolling: i18n('Rolling expiry'),
      'post-merge': i18n('Post-Merge history'),
      full: i18n('Full block history'),
    },
  }),

  executionPort: Value.number({
    name: i18n('Execution peer port'),
    description: i18n(
      'TCP and UDP port for Peer Network. Nethermind advertises this port to peers, so change it only if another service already uses it, then set the same external port on Peer Network.',
    ),
    required: true,
    default: DEFAULT_P2P_PORT,
    min: 1025,
    max: 65535,
    integer: true,
    step: 1,
    units: null,
  }),

  executionPeers: Value.number({
    name: i18n('Maximum execution peers'),
    description: i18n('Higher peer limits use more RAM and bandwidth.'),
    required: true,
    default: 50,
    min: 1,
    max: 200,
    integer: true,
    step: 1,
    units: null,
  }),
})

export const configure = sdk.Action.withInput(
  'configure',
  async () => ({
    name: i18n('Settings'),
    description: i18n(
      'Choose storage, memory profile, history retention, and peer limits.',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Configuration'),
    visibility: 'enabled',
  }),
  inputSpec,
  async () => {
    const store = await storeJson.read().once()
    if (!store) return undefined
    return {
      storage: store.storage ?? unset,
      memoryProfile: effectiveMemoryProfile(
        store.memoryProfile ?? recommendedProfile(),
      ),
      history: store.history,
      executionPort: store.executionPort,
      executionPeers: store.executionPeers,
    }
  },
  async ({ effects, input }) => {
    if (input.storage === unset)
      throw new Error(i18n('Choose a storage location.'))

    const memoryProfile = input.memoryProfile
    if (memoryProfile !== 'shared' && memoryProfile !== 'dedicated')
      throw new Error(i18n('Choose a memory profile.'))

    if (memoryProfile === 'dedicated' && !isHighRam())
      throw new Error(
        i18n(
          'Dedicated Node requires at least 24 GiB of RAM available to the service. Choose Shared Server instead.',
        ),
      )

    if ([WALLET_RPC_PORT, ENGINE_API_PORT].includes(input.executionPort))
      throw new Error(
        i18n(
          'Peer ports must be distinct and cannot use an internal API port.',
        ),
      )

    const target =
      input.storage === LOCAL_STORAGE_ID
        ? { kind: 'local' as const, disk: await localDiskUsage() }
        : {
            kind: 'shared' as const,
            grant: (await sdk.getSharedVolumes(effects).once()).find(
              (volume) => volume.id === input.storage,
            ),
          }
    let previousPort = DEFAULT_P2P_PORT
    await storeJson.update(effects, (current) => {
      const previous = current ?? storeJson.validate({})
      const storageChanged = previous.storage !== input.storage
      if (target.kind === 'local') {
        const { disk } = target
        const need = minimumHistoryBytes[input.history]
        if (disk && disk.total < need)
          throw new Error(
            i18n(
              'The StartOS data drive has only ${total} of total capacity; the chosen history needs at least ${need}. Choose less history or select a larger shared volume.',
              {
                total: formatStorageSize(disk.total),
                need: formatStorageSize(need),
              },
            ),
          )
        // Existing chain data counts toward the history’s capacity requirement.
        if (storageChanged && disk && disk.available < need)
          throw new Error(
            i18n(
              'The StartOS data drive has only ${free} free; the chosen history needs at least ${need}. Free up space, or grant and select a larger shared volume.',
              {
                free: formatStorageSize(disk.available),
                need: formatStorageSize(need),
              },
            ),
          )
      } else {
        const issue = sharedStorageSelectionIssue(
          target.grant,
          previous.storage,
        )
        if (issue === 'unavailable')
          throw new Error(
            i18n(
              'Grant read/write access to an available volume and try again.',
            ),
          )
        if (issue === 'network')
          throw new Error(
            i18n(
              'Network volumes cannot hold blockchain data. Choose the StartOS data drive or a volume on a local disk.',
            ),
          )
      }
      previousPort = previous.executionPort
      return {
        ...previous,
        storage: input.storage,
        memoryProfile,
        history: input.history,
        executionPort: input.executionPort,
        executionPeers: input.executionPeers,
        fullySynced: !storageChanged && previous.fullySynced,
      }
    })

    if (previousPort !== input.executionPort) {
      await sdk.MultiHost.of(effects, PEER_HOST_ID).retirePort(previousPort)
    }
  },
)
