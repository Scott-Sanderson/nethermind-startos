import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:2',
  releaseNotes: {
    en_US: `Wallet RPC is easier to find and more honest about whether it is ready.

- The Wallet RPC interface is now named Wallet RPC (needs token), its description says that its addresses need your token, and each address ends in a placeholder that names the Wallet RPC URL action, where you get the full URL. The action sits in a new Wallet group and names MetaMask and Rabby.
- A task points to the Wallet RPC URL action after you install, update to this version, or restore from a backup. It goes away when you run the action.
- An address used without the token now explains itself: opened in a browser it shows where to get the full URL, and wallets and apps receive the same sentence with the 401 response.
- Wallet RPC reports ready only while the node is at the chain head. If Nethermind is syncing, or no new block has arrived for 36 seconds, it says the node is behind.
- Execution Sync no longer says "Synced" when the newest block is old. It shows how long ago the last block arrived and that it is waiting for consensus.
- The service log counts requests refused for a missing or wrong token, without recording the address that was tried.`,
    es_ES: `RPC de cartera es más fácil de encontrar y más claro sobre si está listo.

- La interfaz RPC de cartera se llama ahora RPC de cartera (requiere token), su descripción indica que sus direcciones necesitan su token, y cada dirección termina en un marcador que nombra la acción URL de Wallet RPC, donde se obtiene la URL completa. La acción está en un nuevo grupo Cartera y menciona MetaMask y Rabby.
- Una tarea señala la acción URL de Wallet RPC después de instalar, de actualizar a esta versión o de restaurar una copia de seguridad. Desaparece cuando ejecuta la acción.
- Una dirección usada sin el token ahora se explica sola: abierta en un navegador muestra dónde obtener la URL completa, y las billeteras y aplicaciones reciben la misma frase con la respuesta 401.
- RPC de cartera solo indica que está listo mientras el nodo está en la cabeza de la cadena. Si Nethermind está sincronizando, o no ha llegado ningún bloque nuevo en 36 segundos, indica que el nodo va por detrás.
- Sincronización de ejecución ya no dice «Sincronizado» cuando el bloque más reciente es antiguo. Muestra cuánto hace que llegó el último bloque y que espera al consenso.
- El registro del servicio cuenta las solicitudes rechazadas por un token ausente o incorrecto, sin anotar la dirección que se intentó.`,
    de_DE: `Wallet-RPC ist leichter zu finden und zeigt ehrlicher an, ob es bereit ist.

- Die Schnittstelle Wallet-RPC heißt jetzt Wallet-RPC (Token erforderlich), ihre Beschreibung weist darauf hin, dass ihre Adressen Ihr Token benötigen, und jede Adresse endet mit einem Platzhalter, der die Aktion Wallet-RPC-URL nennt, in der Sie die vollständige URL erhalten. Die Aktion steht in der neuen Gruppe Wallet und nennt MetaMask und Rabby.
- Eine Aufgabe weist auf die Aktion Wallet-RPC-URL hin: nach der Installation, nach dem Update auf diese Version und nach dem Wiederherstellen aus einem Backup. Sie verschwindet, sobald Sie die Aktion ausführen.
- Eine ohne Token verwendete Adresse erklärt sich jetzt selbst: Im Browser geöffnet zeigt sie, wo Sie die vollständige URL erhalten, und Wallets und Apps erhalten denselben Satz mit der 401-Antwort.
- Wallet-RPC meldet sich nur als bereit, solange der Node an der Spitze der Chain ist. Wenn Nethermind synchronisiert oder seit 36 Sekunden kein neuer Block eingetroffen ist, meldet es, dass der Node zurückliegt.
- Ausführungs-Synchronisierung meldet nicht mehr „Synchronisiert“, wenn der neueste Block alt ist. Sie zeigt, wie lange der letzte Block zurückliegt, und dass sie auf den Konsens wartet.
- Das Dienstprotokoll zählt Anfragen, die wegen eines fehlenden oder falschen Tokens abgelehnt wurden, ohne die versuchte Adresse aufzuzeichnen.`,
    pl_PL: `Wallet RPC łatwiej znaleźć i rzetelniej informuje, czy jest gotowe.

- Interfejs Wallet RPC nazywa się teraz Wallet RPC (wymaga tokena), jego opis informuje, że adresy wymagają Twojego tokena, a każdy adres kończy się symbolem zastępczym, który wskazuje akcję Adres URL Wallet RPC, gdzie otrzymasz pełny adres URL. Akcja znajduje się w nowej grupie Portfel i wymienia MetaMask oraz Rabby.
- Zadanie wskazuje akcję Adres URL Wallet RPC po instalacji, po aktualizacji do tej wersji i po przywróceniu z kopii zapasowej. Znika po uruchomieniu akcji.
- Adres użyty bez tokena sam się teraz objaśnia: otwarty w przeglądarce pokazuje, skąd wziąć pełny adres URL, a portfele i aplikacje otrzymują to samo zdanie wraz z odpowiedzią 401.
- Wallet RPC zgłasza gotowość tylko wtedy, gdy węzeł jest na czole łańcucha. Jeśli Nethermind się synchronizuje lub przez 36 sekund nie nadszedł nowy blok, informuje, że węzeł jest w tyle.
- Synchronizacja wykonawcza nie zgłasza już „Zsynchronizowano”, gdy najnowszy blok jest stary. Pokazuje, jak dawno nadszedł ostatni blok, i że czeka na konsensus.
- Dziennik usługi zlicza żądania odrzucone z powodu brakującego lub błędnego tokena, nie zapisując adresu, którego próbowano.`,
    fr_FR: `RPC de portefeuille est plus facile à trouver et indique plus fidèlement s’il est prêt.

- L’interface RPC de portefeuille s’appelle désormais RPC de portefeuille (jeton requis), sa description indique que ses adresses nécessitent votre jeton, et chaque adresse se termine par un texte de substitution qui nomme l’action URL RPC de portefeuille, où vous obtenez l’URL complète. L’action se trouve dans un nouveau groupe Portefeuille et mentionne MetaMask et Rabby.
- Une tâche signale l’action URL RPC de portefeuille après l’installation, après la mise à jour vers cette version et après une restauration depuis une sauvegarde. Elle disparaît lorsque vous lancez l’action.
- Une adresse utilisée sans le jeton s’explique désormais d’elle-même : ouverte dans un navigateur, elle indique où obtenir l’URL complète, et les portefeuilles et applications reçoivent la même phrase avec la réponse 401.
- RPC de portefeuille ne se déclare prêt que lorsque le nœud est à la tête de la chaîne. Si Nethermind se synchronise, ou si aucun nouveau bloc n’est arrivé depuis 36 secondes, il indique que le nœud est en retard.
- Synchronisation d’exécution n’affiche plus « Synchronisé » lorsque le bloc le plus récent est ancien. Elle indique depuis combien de temps le dernier bloc est arrivé et qu’elle attend le consensus.
- Le journal du service compte les requêtes refusées pour un jeton absent ou incorrect, sans enregistrer l’adresse essayée.`,
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
