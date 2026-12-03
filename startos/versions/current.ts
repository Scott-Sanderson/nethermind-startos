import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:0',
  releaseNotes: {
    en_US: 'Initial release of Nethermind 2.3.0 for StartOS.',
    es_ES: 'Versión inicial de Nethermind 2.3.0 para StartOS.',
    de_DE: 'Erste Veröffentlichung von Nethermind 2.3.0 für StartOS.',
    pl_PL: 'Pierwsze wydanie Nethermind 2.3.0 dla StartOS.',
    fr_FR: 'Première version de Nethermind 2.3.0 pour StartOS.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
