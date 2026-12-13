import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:1',
  releaseNotes: {
    en_US: `Stability fixes for Nethermind 2.3.0.

- Wallets no longer lose their connection to Wallet RPC after a few seconds of inactivity.
- Wallet RPC and the health checks ride out a stall of a few seconds on a busy server instead of restarting.
- Execution Sync shows progress through the last stages of Snap Sync, and stops reporting that the previous state database is being cleared once that has finished.
- Execution Sync no longer rounds progress up to 100.0% before it is complete, and names Nethermind's RPC instead of Wallet RPC when the node is too busy to answer.
- The "sync complete" notification is sent again after you move the blockchain to different storage or restore from a backup.
- A peer with an unusual client name can no longer garble the Connected Peers page.
- On a server that no longer has enough RAM for Dedicated Node, Nethermind runs with the Shared Server memory limits.
- Network shared volumes can no longer be chosen for blockchain storage. A node that already uses one keeps running; move it to a local disk when you can.`,
    es_ES: `Correcciones de estabilidad para Nethermind 2.3.0.

- Las billeteras ya no pierden la conexión con RPC de cartera tras unos segundos de inactividad.
- RPC de cartera y las comprobaciones de estado toleran una pausa de unos segundos en un servidor ocupado en lugar de reiniciarse.
- Sincronización de ejecución muestra el progreso durante las últimas etapas de Snap Sync y deja de indicar que se está limpiando la base de datos de estado anterior cuando eso ha terminado.
- Sincronización de ejecución ya no redondea el progreso a 100.0% antes de completarse, y nombra el RPC de Nethermind en lugar de RPC de cartera cuando el nodo está demasiado ocupado para responder.
- La notificación de sincronización completada vuelve a enviarse después de mover la cadena de bloques a otro almacenamiento o de restaurar una copia de seguridad.
- Un par con un nombre de cliente inusual ya no puede desordenar la página Pares conectados.
- En un servidor que ya no tiene suficiente RAM para Nodo dedicado, Nethermind funciona con los límites de memoria de Servidor compartido.
- Los volúmenes compartidos de red ya no pueden elegirse para almacenar la cadena. Un nodo que ya usa uno sigue funcionando; trasládelo a un disco local cuando pueda.`,
    de_DE: `Stabilitätskorrekturen für Nethermind 2.3.0.

- Wallets verlieren die Verbindung zu Wallet-RPC nicht mehr nach wenigen Sekunden Inaktivität.
- Wallet-RPC und die Zustandsprüfungen überstehen eine Verzögerung von wenigen Sekunden auf einem ausgelasteten Server, statt neu zu starten.
- Ausführungs-Synchronisierung zeigt den Fortschritt auch in den letzten Phasen von Snap-Sync an und meldet nicht länger, dass die vorherige Zustands-DB bereinigt wird, sobald das abgeschlossen ist.
- Ausführungs-Synchronisierung rundet den Fortschritt nicht mehr auf 100.0% auf, bevor er abgeschlossen ist, und nennt das Nethermind-RPC statt Wallet-RPC, wenn der Node zu beschäftigt ist, um zu antworten.
- Die Benachrichtigung über die abgeschlossene Synchronisierung wird erneut gesendet, nachdem Sie die Blockchain auf einen anderen Speicher verlegt oder ein Backup wiederhergestellt haben.
- Ein Peer mit einem ungewöhnlichen Client-Namen kann die Seite Verbundene Peers nicht mehr durcheinanderbringen.
- Auf einem Server, der nicht mehr genug RAM für Dedizierter Node hat, läuft Nethermind mit den Speichergrenzen von Geteilter Server.
- Netzwerk-Volumes können nicht mehr als Blockchain-Speicher gewählt werden. Ein Node, der bereits eines nutzt, läuft weiter; verlegen Sie ihn bei Gelegenheit auf ein lokales Laufwerk.`,
    pl_PL: `Poprawki stabilności dla Nethermind 2.3.0.

- Portfele nie tracą już połączenia z Wallet RPC po kilku sekundach bezczynności.
- Wallet RPC i kontrole stanu wytrzymują kilkusekundowy przestój na obciążonym serwerze, zamiast uruchamiać się ponownie.
- Synchronizacja wykonawcza pokazuje postęp w ostatnich etapach Snap Sync i przestaje zgłaszać czyszczenie poprzedniej bazy stanu, gdy zostało ono zakończone.
- Synchronizacja wykonawcza nie zaokrągla już postępu do 100.0% przed jego zakończeniem, i wskazuje RPC Nethermind zamiast Wallet RPC, gdy węzeł jest zbyt zajęty, by odpowiedzieć.
- Powiadomienie o zakończeniu synchronizacji jest ponownie wysyłane po przeniesieniu łańcucha bloków na inny magazyn lub przywróceniu kopii zapasowej.
- Peer z nietypową nazwą klienta nie może już zniekształcić strony Połączone peery.
- Na serwerze, który nie ma już dość pamięci RAM dla profilu Dedykowany, Nethermind działa z limitami pamięci profilu Współdzielony.
- Sieciowych wolumenów współdzielonych nie można już wybrać jako magazynu łańcucha. Węzeł, który już z takiego korzysta, działa dalej; przenieś go na dysk lokalny, gdy będzie to możliwe.`,
    fr_FR: `Correctifs de stabilité pour Nethermind 2.3.0.

- Les portefeuilles ne perdent plus leur connexion à RPC de portefeuille après quelques secondes d’inactivité.
- RPC de portefeuille et les contrôles d’état supportent un blocage de quelques secondes sur un serveur chargé au lieu de redémarrer.
- Synchronisation d’exécution affiche la progression pendant les dernières étapes de Snap Sync et cesse d’indiquer le nettoyage de la base d’état précédente une fois celui-ci terminé.
- Synchronisation d’exécution n’arrondit plus la progression à 100.0% avant qu’elle soit terminée, et désigne le RPC de Nethermind au lieu de RPC de portefeuille lorsque le nœud est trop occupé pour répondre.
- La notification de fin de synchronisation est de nouveau envoyée après le déplacement de la blockchain vers un autre stockage ou la restauration d’une sauvegarde.
- Un pair au nom de client inhabituel ne peut plus désorganiser la page Pairs connectés.
- Sur un serveur qui n’a plus assez de RAM pour Nœud dédié, Nethermind fonctionne avec les limites de mémoire de Serveur partagé.
- Les volumes partagés réseau ne peuvent plus être choisis pour le stockage de la chaîne. Un nœud qui en utilise déjà un continue de fonctionner ; déplacez-le vers un disque local dès que possible.`,
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
