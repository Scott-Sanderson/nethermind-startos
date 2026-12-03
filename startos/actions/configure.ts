import { sdk } from '../sdk'
import { i18n } from '../i18n'
import { storeJson } from '../fileModels/store.json'
import {
  DEFAULT_P2P_PORT,
  ENGINE_API_PORT,
  FULL_HISTORY_MIN_BYTES,
  LOCAL_STORAGE_ID,
  MemoryProfile,
  PEER_HOST_ID,
  POST_MERGE_MIN_BYTES,
  ROLLING_MIN_BYTES,
  WALLET_RPC_PORT,
  formatStorageSize,
  isHighRam,
  isLowRam,
  localDiskUsage,
} from '../utils'

const { InputSpec, Value } = sdk
const unset = '__choose__'

const resourceWarning = isLowRam()
  ? i18n(
      'This device has less than 16 GB of RAM. Running Ethereum Mainnet (Nethermind + a consensus client such as Nimbus) uses ~10–12 GiB combined even in Minimal RAM mode and can OOM-crash if other heavy services run alongside it. Choose Minimal RAM, keep peer limits low, and stop other heavy services during initial sync.',
    )
  : i18n(
      'Ethereum Mainnet (Nethermind + a consensus client such as Nimbus) is memory-intensive (~12–14 GiB combined in Shared Server mode, ~10–12 GiB in Minimal RAM mode, or ~18–21 GiB in Dedicated Node mode) and StartOS servers typically run without swap. Choose Shared Server or Minimal RAM if you run Bitcoin, Mempool, or other services alongside Ethereum; choose Dedicated Node only on a dedicated 32 GB+ server.',
    )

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
    for (const grant of writableGrants) {
      values[grant.id] =
        grant.availability === 'unavailable'
          ? i18n('${name} (unavailable)', { name: grant.name })
          : grant.name
    }
    const selected = await storeJson.read((s) => s.storage).once()
    if (selected && selected !== LOCAL_STORAGE_ID && !values[selected])
      values[selected] = i18n('Previously selected volume is unavailable')
    return {
      name: i18n('Blockchain storage'),
      description: i18n(
        'Grant read/write access to a shared volume in System Shared Volumes before selecting it. Mainnet rolling expiry needs at least 750 GiB (1 TB+ recommended). Changing storage does not move existing data.',
      ),
      warning: null,
      default: unset,
      values,
      disabled: false,
    }
  }),

  memoryProfile: Value.dynamicSelect(async () => {
    const highRam = isHighRam()
    const values: Record<string, string> = {
      [unset]: i18n('Choose memory profile'),
      shared: i18n('Shared Server — ~7–9 GiB RAM (Recommended)'),
      'low-ram': i18n('Minimal RAM — ~6–7 GiB RAM (16 GB / crowded servers)'),
    }
    if (highRam) {
      values.dedicated = i18n(
        'Dedicated Ethereum Node — ~14–16+ GiB RAM (32 GB+ dedicated server)',
      )
    }
    return {
      name: i18n('Memory profile'),
      description: i18n(
        'Controls Nethermind’s RocksDB/FlatDb caches and .NET GC heap ceiling. Shared Server leaves plenty of RAM for Bitcoin, Mempool, and other StartOS services; Minimal RAM targets 16 GB or heavily loaded servers; Dedicated Node uses most available RAM for maximum sync and RPC speed on a dedicated 32 GB+ box.',
      ),
      warning: highRam
        ? null
        : i18n(
            'Dedicated Node is hidden on devices with less than 32 GB of RAM to prevent out-of-memory crashes.',
          ),
      default: unset,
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
      'TCP and UDP port used for execution peers. Changing this port retires the previous port binding and restarts Nethermind.',
    ),
    required: true,
    default: DEFAULT_P2P_PORT,
    min: 1025,
    max: 65535,
    integer: true,
    step: 1,
    units: null,
  }),

  executionPeers: Value.dynamicNumber(async () => {
    const lowRam = isLowRam()
    return {
      name: i18n('Maximum execution peers'),
      description: i18n(
        'Higher peer limits use more RAM and bandwidth. Capped at 50 on devices with less than 16 GB of RAM.',
      ),
      warning: null,
      placeholder: null,
      required: true,
      default: lowRam ? 25 : 50,
      min: 1,
      max: lowRam ? 50 : 200,
      integer: true,
      step: 1,
      units: null,
      disabled: false,
    }
  }),

  thermalProtection: Value.select({
    name: i18n('Thermal protection'),
    description: i18n(
      'Protects compact servers from overheating during sync by dynamically throttling Nethermind CPU cores and disk I/O without restarting. Changes apply immediately without interrupting sync.',
    ),
    default: 'auto',
    values: {
      auto: i18n('Automatic (Recommended)'),
      quiet: i18n('Low Heat / Quiet'),
      off: i18n('Monitoring Only'),
    },
  }),
})

export const configure = sdk.Action.withInput(
  'configure',
  async () => ({
    name: i18n('Settings'),
    description: i18n(
      'Choose storage, memory profile, history retention, peer limits, and thermal protection.',
    ),
    warning: resourceWarning,
    allowedStatuses: 'any',
    group: i18n('Configuration'),
    visibility: 'enabled',
  }),
  inputSpec,
  async () => {
    const store = await storeJson.read().once()
    if (!store) return undefined
    const maxPeers = isLowRam() ? 50 : 200
    const profile =
      store.memoryProfile === 'dedicated' && !isHighRam()
        ? 'shared'
        : (store.memoryProfile ?? unset)
    return {
      storage: store.storage ?? unset,
      memoryProfile: profile,
      history: store.history,
      executionPort: store.executionPort,
      executionPeers: Math.min(store.executionPeers, maxPeers),
      thermalProtection: store.thermalProtection,
    }
  },
  async ({ effects, input }) => {
    if (input.storage === unset)
      throw new Error(i18n('Choose a storage location.'))

    if (input.memoryProfile === unset)
      throw new Error(i18n('Choose a memory profile.'))

    if (input.memoryProfile === 'dedicated' && !isHighRam())
      throw new Error(
        i18n(
          'Dedicated Ethereum Node requires at least 32 GB of RAM. Choose Shared Server or Minimal RAM instead.',
        ),
      )

    if (input.storage === LOCAL_STORAGE_ID) {
      const disk = await localDiskUsage()
      if (disk) {
        if (disk.total < ROLLING_MIN_BYTES) {
          throw new Error(
            i18n(
              'The StartOS data drive (${total}) is too small for Ethereum Mainnet (at least 750 GiB required). Grant and select a larger shared volume instead.',
              { total: formatStorageSize(disk.total) },
            ),
          )
        }
        if (
          input.history === 'post-merge' &&
          disk.total < POST_MERGE_MIN_BYTES
        ) {
          throw new Error(
            i18n(
              'The StartOS data drive (${total}) is too small for Post-Merge history (at least 1.3 TiB required). Choose Rolling expiry or select a larger shared volume.',
              { total: formatStorageSize(disk.total) },
            ),
          )
        }
        if (input.history === 'full' && disk.total < FULL_HISTORY_MIN_BYTES) {
          throw new Error(
            i18n(
              'The StartOS data drive (${total}) is too small for Full block history (at least 1.8 TiB required). Choose Rolling expiry or select a larger shared volume.',
              { total: formatStorageSize(disk.total) },
            ),
          )
        }
      }
    } else {
      const grant = (await sdk.getSharedVolumes(effects).once()).find(
        (v) => v.id === input.storage,
      )
      if (!grant || grant.readonly || grant.availability === 'unavailable')
        throw new Error(
          i18n('Grant read/write access to an available volume and try again.'),
        )
    }

    if ([WALLET_RPC_PORT, ENGINE_API_PORT].includes(input.executionPort))
      throw new Error(
        i18n(
          'Peer ports must be distinct and cannot use an internal API port.',
        ),
      )

    const prev = await storeJson.read().once()
    const oldPort = prev?.executionPort
    const memoryProfile = input.memoryProfile as MemoryProfile
    const restartRequired =
      !prev ||
      prev.storage !== input.storage ||
      prev.memoryProfile !== memoryProfile ||
      prev.history !== input.history ||
      prev.executionPort !== input.executionPort ||
      prev.executionPeers !== input.executionPeers

    await storeJson.merge(effects, {
      storage: input.storage,
      memoryProfile,
      history: input.history,
      executionPort: input.executionPort,
      executionPeers: input.executionPeers,
      thermalProtection: input.thermalProtection,
    })

    if (oldPort && oldPort !== input.executionPort) {
      await sdk.MultiHost.of(effects, PEER_HOST_ID).retirePort(oldPort)
    }

    return {
      version: '1',
      title: i18n('Configuration saved'),
      message: restartRequired
        ? i18n(
            'The service restarts when settings change. Confirm the advertised external port matches the peer port.',
          )
        : i18n(
            'Thermal protection updated immediately without restarting Nethermind.',
          ),
      result: null,
    }
  },
)
