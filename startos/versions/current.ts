import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:1',
  releaseNotes: {
    en_US:
      'Simplify Settings → Memory profile to two concise options in ascending RAM order (Shared Server and Dedicated Node) with compact combined Ethereum RAM labels that fit cleanly without scrolling and dynamically recommend Shared Server on 32 GB boxes and Dedicated Node on 64 GB+ boxes (automatically migrating any legacy Minimal RAM setting to Shared Server); report high disk and CPU load as informational System Resources notices under success instead of spinning the service status, reserving the loading swirl for memory pressure.',
    es_ES:
      'Simplifica Ajustes → Perfil de memoria a dos opciones concisas en orden ascendente de RAM (Servidor compartido y Nodo dedicado) con etiquetas compactas de RAM total de Ethereum sin desplazamiento horizontal y recomendación dinámica (Servidor compartido en 32 GB, Nodo dedicado en 64 GB+; migra automáticamente cualquier ajuste previo de RAM mínima a Servidor compartido); muestra la carga alta de disco y CPU como aviso informativo en Recursos del sistema sin girar el estado del servicio, reservando el indicador de carga para presión de memoria.',
    de_DE:
      'Vereinfacht Einstellungen → Speicherprofil auf zwei kurze Optionen in aufsteigender RAM-Reihenfolge (Geteilter Server und Dedizierter Node) mit kompakten Gesamt-RAM-Angaben ohne horizontales Scrollen und dynamischer Empfehlung (Geteilter Server bei 32 GB, Dedizierter Node ab 64 GB; migriert ein bisheriges Minimaler-RAM-Profil automatisch auf Geteilter Server); meldet hohe Festplatten- und CPU-Last in Systemressourcen als Hinweis unter Erfolg ohne Drehsymbol und reserviert das Lade-Symbol für Speicherdruck.',
    pl_PL:
      'Upraszcza Ustawienia → Profil pamięci do dwóch zwięzłych opcji w kolejności rosnącej RAM (Współdzielony serwer i Dedykowany węzeł) z krótkimi etykietami łącznego RAM bez przewijania i dynamiczną rekomendacją (Współdzielony serwer na 32 GB, Dedykowany węzeł na 64 GB+; automatycznie migruje wcześniejszy tryb Minimalny RAM do Współdzielony serwer); raportuje wysokie obciążenie dysku i CPU jako komunikat informacyjny w Zasobach systemu bez ikony ładowania, rezerwując ją dla presji pamięci.',
    fr_FR:
      'Simplifie Paramètres → Profil mémoire en deux options concises par ordre croissant de RAM (Serveur partagé et Nœud dédié) avec des libellés compacts de RAM Ethereum totale sans défilement horizontal et une recommandation dynamique (Serveur partagé sur 32 Go, Nœud dédié sur 64 Go+ ; migre automatiquement l’ancien profil RAM minimale vers Serveur partagé) ; affiche la charge disque/CPU élevée comme avis informatif dans Ressources système sans indicateur de chargement, réservé à la pression mémoire.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
