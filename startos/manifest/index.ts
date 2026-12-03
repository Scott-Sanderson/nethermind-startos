import { setupManifest } from '@start9labs/start-sdk'
import { short, long } from './i18n'

export const manifest = setupManifest({
  id: 'nethermind',
  title: 'Nethermind',
  license: 'LGPL-3.0-only',
  packageRepo: 'https://github.com/Start9-Community/nethermind-startos',
  upstreamRepo: 'https://github.com/NethermindEth/nethermind',
  marketingUrl: 'https://nethermind.io/',
  donationUrl: null,
  description: { short, long },
  hardwareRequirements: {
    ram: 24 * 1024 ** 3, // admits 32 GB hosts whose iGPU carve-out reduces reported RAM
  },
  sharedVolumes: true,
  volumes: ['config', 'chain', 'engine-auth'],
  images: {
    nethermind: {
      source: { dockerTag: 'nethermind/nethermind:2.3.0' },
      arch: ['x86_64', 'aarch64'],
      emulateMissing: false,
    },
  },
})
