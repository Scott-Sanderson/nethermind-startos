import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.2.2:1',
  releaseNotes: {
    en_US:
      'Add required Memory Profile selection (Shared Server, Minimal RAM, Dedicated Ethereum Node) with upfront RAM warnings, .NET GC heap limits, FlatDb cache bounds, and MALLOC_ARENA_MAX tuning to cut steady-state RAM usage by 40–58% when sharing a server with other StartOS services; fix System Resources health check to report true host RAM across all running services instead of per-container LXCFS RAM.',
    es_ES:
      'Añade la selección obligatoria de perfil de memoria (Servidor compartido, RAM mínima, Nodo dedicado de Ethereum) con avisos previos de RAM, límites de heap GC de .NET, límites de caché FlatDb y ajuste MALLOC_ARENA_MAX para reducir el consumo de RAM en un 40–58 % en servidores compartidos; corrige el chequeo de Recursos del sistema para mostrar la RAM real del servidor en todos los servicios en lugar de la RAM virtualizada por contenedor de LXCFS.',
    de_DE:
      'Fügt die erforderliche Speicherprofil-Auswahl (Geteilter Server, Minimaler RAM, Dedizierter Ethereum-Node) mit RAM-Warnung, .NET-GC-Heap-Limits, FlatDb-Cache-Grenzen und MALLOC_ARENA_MAX hinzu, um den RAM-Verbrauch auf geteilten Servern um 40–58 % zu senken; korrigiert die Systemressourcen-Prüfung, sodass der echte Host-RAM aller Dienste statt nur der LXCFS-Container-Ansicht angezeigt wird.',
    pl_PL:
      'Dodaje wymagany wybór profilu pamięci (Współdzielony serwer, Minimalny RAM, Dedykowany węzeł Ethereum) z ostrzeżeniem RAM, limitami sterty .NET GC, limitami pamięci podręcznej FlatDb i strojeniem MALLOC_ARENA_MAX, zmniejszając zużycie RAM o 40–58% na współdzielonych serwerach; naprawia kontrolę Zasobów systemu, aby raportowała rzeczywiste zużycie RAM całego hosta zamiast per-kontenerowego LXCFS.',
    fr_FR:
      'Ajoute la sélection obligatoire du profil mémoire (Serveur partagé, RAM minimale, Nœud Ethereum dédié) avec avertissement RAM, plafonds de tas GC .NET, limites de cache FlatDb et réglage MALLOC_ARENA_MAX pour réduire l’utilisation RAM de 40–58 % sur les serveurs partagés ; corrige la vérification Ressources système pour afficher la vraie RAM de l’hôte plutôt que la vue LXCFS par conteneur.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
