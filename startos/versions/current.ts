import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:0',
  releaseNotes: {
    en_US:
      'Update Nethermind to 2.3.0 (.NET 11, faster FlatDb block processing with trie node buffer, resumable Flat Snap Sync range phase, faster RPC and sync serving, and RPC/P2P availability during startup backlog). Replace deprecated Init.MemoryHint and FlatDb.TrieCacheMemoryBudget flags with Db.SharedBlockCacheSize, Db.StateDbRowCacheSize, and FlatDb.CompressedNodeRecordBufferMemoryBudget. Note: upgrading from 2.2.2 runs a one-time background receipts migration (adding ~18–40 GB on disk while following the chain) and cannot be downgraded to 2.2.2 afterwards.',
    es_ES:
      'Actualiza Nethermind a 2.3.0 (.NET 11, procesamiento de bloques FlatDb más rápido con búfer de nodos trie, reanudación de la fase de rangos de Flat Snap Sync, RPC y servicio de sincronización más rápidos y disponibilidad de RPC/P2P durante el arranque). Sustituye las opciones obsoletas Init.MemoryHint y FlatDb.TrieCacheMemoryBudget por Db.SharedBlockCacheSize, Db.StateDbRowCacheSize y FlatDb.CompressedNodeRecordBufferMemoryBudget. Nota: actualizar desde 2.2.2 ejecuta una migración única en segundo plano de recibos (+18–40 GB en disco mientras sigue la cadena) y no permite volver a 2.2.2.',
    de_DE:
      'Aktualisiert Nethermind auf 2.3.0 (.NET 11, schnellere FlatDb-Blockverarbeitung mit Trie-Node-Puffer, fortsetzbare Flat-Snap-Sync-Range-Phase, schnelleres RPC/Sync-Serving sowie RPC/P2P-Verfügbarkeit beim Start-Backlog). Ersetzt die veralteten Optionen Init.MemoryHint und FlatDb.TrieCacheMemoryBudget durch Db.SharedBlockCacheSize, Db.StateDbRowCacheSize und FlatDb.CompressedNodeRecordBufferMemoryBudget. Hinweis: Beim Update von 2.2.2 läuft einmalig im Hintergrund eine Receipts-Migration (+18–40 GB Speicher bei laufender Synchronisierung); ein Downgrade auf 2.2.2 ist danach nicht möglich.',
    pl_PL:
      'Aktualizuje Nethermind do wersji 2.3.0 (.NET 11, szybsze przetwarzanie bloków FlatDb z buforem węzłów trie, wznawianie fazy zakresów Flat Snap Sync, szybsze RPC i serwowanie synchronizacji oraz dostępność RPC/P2P podczas nadrabiania zaległości startowych). Zastępuje przestarzałe flagi Init.MemoryHint i FlatDb.TrieCacheMemoryBudget opcjami Db.SharedBlockCacheSize, Db.StateDbRowCacheSize i FlatDb.CompressedNodeRecordBufferMemoryBudget. Uwaga: aktualizacja z 2.2.2 uruchamia jednorazową migrację pokwitowań w tle (+18–40 GB na dysku przy zachowaniu synchronizacji) i uniemożliwia późniejszy powrót do 2.2.2.',
    fr_FR:
      'Met à jour Nethermind vers 2.3.0 (.NET 11, traitement de blocs FlatDb plus rapide avec tampon de nœuds trie, reprise de la phase de plages Flat Snap Sync, RPC et service de synchronisation plus rapides, et disponibilité RPC/P2P pendant le rattrapage au démarrage). Remplace les options obsolètes Init.MemoryHint et FlatDb.TrieCacheMemoryBudget par Db.SharedBlockCacheSize, Db.StateDbRowCacheSize et FlatDb.CompressedNodeRecordBufferMemoryBudget. Remarque : la mise à jour depuis 2.2.2 lance une migration unique des reçus en arrière-plan (+18–40 Go sur disque tout en suivant la chaîne) sans retour possible vers 2.2.2.',
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
