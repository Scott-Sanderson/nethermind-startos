import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.2.2:0',
  releaseNotes: {
    en_US:
      'Initial StartOS release of Nethermind for Ethereum Mainnet with shared-volume storage, RAM- and CPU-aware tuning, automatic thermal protection with live CPU/I/O throttling, system resource pressure monitoring, gateway-consistent peer monitoring, detailed sync progress, automated log health alerts, Explorer actions (Connected Peers & Ethereum Pulse), and a System & Log Summary diagnostic action.',
    es_ES:
      'Lanzamiento inicial en StartOS de Nethermind para Ethereum Mainnet con almacenamiento en volúmenes compartidos, ajuste según RAM y CPU, protección térmica automática con limitación dinámica de CPU/E/S, supervisión de recursos del sistema, supervisión de pasarela de pares, progreso detallado de sincronización, alertas automáticas de registros, acciones del Explorador (Pares conectados y Pulso de Ethereum) y resumen de diagnóstico del sistema y registros.',
    de_DE:
      'Erste StartOS-Version von Nethermind für Ethereum Mainnet mit gemeinsam genutztem Speicher, RAM- und CPU-bewusster Abstimmung, automatischem Wärmeschutz mit dynamischer CPU-/I/O-Drosselung, Überwachung der Systemressourcen, Peer-Gateway-Prüfung, detailliertem Synchronisierungsfortschritt, automatischer Protokollüberwachung, Explorer-Aktionen (Verbundene Peers & Ethereum-Puls) und System- & Protokollübersicht.',
    pl_PL:
      'Pierwsze wydanie Nethermind dla Ethereum Mainnet w StartOS z obsługą wolumenów współdzielonych, dostrajaniem do RAM i CPU, automatyczną ochroną termiczną z dynamicznym ograniczaniem CPU/I/O, monitorowaniem zasobów systemu, kontrolą bramy peerów, szczegółowym postępem synchronizacji, automatycznymi alertami logów, akcjami Eksploratora (Połączone peery i Puls Ethereum) oraz podsumowaniem systemu i logów.',
    fr_FR:
      'Première version StartOS de Nethermind pour Ethereum Mainnet avec stockage sur volumes partagés, réglage adapté à la RAM et au CPU, protection thermique automatique avec bridage dynamique CPU/E/S, surveillance des ressources système, suivi de passerelle des pairs, progression détaillée de la synchronisation, alertes automatiques des journaux, actions de l’Explorateur (Pairs connectés et Pouls d’Ethereum) et résumé système et journaux.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
