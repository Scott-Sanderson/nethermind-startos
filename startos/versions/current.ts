import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '2.3.0:2',
  releaseNotes: {
    en_US: `Wallet RPC is easier to find and more honest about whether it is ready.

- The Wallet RPC interface is now named Wallet RPC (needs token), its description says that its addresses need your token, and each address ends in a placeholder that names the Wallet RPC URL action, where you get the full URL. The action sits in a new Wallet group and names MetaMask and Rabby.
- A task points to the Wallet RPC URL action after you install, update to this version, or restore from a backup. It goes away when you run the action or dismiss it.
- An address used without the token now explains itself: an HTTPS address opened in a browser shows where to get the full URL, and wallets and apps receive the same sentence with the 401 response.
- Wallet RPC warns that wallet data may be stale while Nethermind is catching up to the chain or when its latest block is more than 36 seconds old.
- Execution Sync no longer says "Synced" when the newest block is old. It shows how old the newest block is and suggests checking the consensus client.
- The service log counts requests refused for a missing or wrong token, without recording the address that was tried.`,
    es_ES: `RPC de cartera es más fácil de encontrar y más claro sobre si está listo.

- La interfaz RPC de cartera se llama ahora RPC de cartera (requiere token), su descripción indica que sus direcciones necesitan su token, y cada dirección termina en un marcador que nombra la acción URL de Wallet RPC, donde se obtiene la URL completa. La acción está en un nuevo grupo Cartera y menciona MetaMask y Rabby.
- Una tarea señala la acción URL de Wallet RPC después de instalar, de actualizar a esta versión o de restaurar una copia de seguridad. Desaparece cuando ejecuta la acción o la descarta.
- Una dirección usada sin el token ahora se explica sola: una dirección HTTPS abierta en un navegador muestra dónde obtener la URL completa, y las billeteras y aplicaciones reciben la misma frase con la respuesta 401.
- RPC de cartera advierte que los datos de la cartera pueden estar desactualizados mientras Nethermind se pone al día con la cadena o si el último bloque tiene más de 36 segundos.
- Sincronización de ejecución ya no dice «Sincronizado» cuando el bloque más reciente es antiguo. Muestra la antigüedad del bloque más reciente y sugiere revisar el cliente de consenso.
- El registro del servicio cuenta las solicitudes rechazadas por un token ausente o incorrecto, sin anotar la dirección que se intentó.`,
    de_DE: `Wallet-RPC ist leichter zu finden und zeigt ehrlicher an, ob es bereit ist.

- Die Schnittstelle Wallet-RPC heißt jetzt Wallet-RPC (Token erforderlich), ihre Beschreibung weist darauf hin, dass ihre Adressen Ihr Token benötigen, und jede Adresse endet mit einem Platzhalter, der die Aktion Wallet-RPC-URL nennt, in der Sie die vollständige URL erhalten. Die Aktion steht in der neuen Gruppe Wallet und nennt MetaMask und Rabby.
- Eine Aufgabe weist auf die Aktion Wallet-RPC-URL hin: nach der Installation, nach dem Update auf diese Version und nach dem Wiederherstellen aus einem Backup. Sie verschwindet, sobald Sie die Aktion ausführen oder die Aufgabe verwerfen.
- Eine ohne Token verwendete Adresse erklärt sich jetzt selbst: Im Browser geöffnet zeigt eine HTTPS-Adresse, wo Sie die vollständige URL erhalten, und Wallets und Apps erhalten denselben Satz mit der 401-Antwort.
- Wallet-RPC warnt vor möglicherweise veralteten Wallet-Daten, solange Nethermind zur Chain aufholt oder der letzte Block älter als 36 Sekunden ist.
- Ausführungs-Synchronisierung meldet nicht mehr „Synchronisiert“, wenn der neueste Block alt ist. Sie zeigt, wie alt der neueste Block ist, und empfiehlt, den Konsens-Client zu prüfen.
- Das Dienstprotokoll zählt Anfragen, die wegen eines fehlenden oder falschen Tokens abgelehnt wurden, ohne die versuchte Adresse aufzuzeichnen.`,
    pl_PL: `Wallet RPC łatwiej znaleźć i rzetelniej informuje, czy jest gotowe.

- Interfejs Wallet RPC nazywa się teraz Wallet RPC (wymaga tokena), jego opis informuje, że adresy wymagają Twojego tokena, a każdy adres kończy się symbolem zastępczym, który wskazuje akcję Adres URL Wallet RPC, gdzie otrzymasz pełny adres URL. Akcja znajduje się w nowej grupie Portfel i wymienia MetaMask oraz Rabby.
- Zadanie wskazuje akcję Adres URL Wallet RPC po instalacji, po aktualizacji do tej wersji i po przywróceniu z kopii zapasowej. Znika po uruchomieniu akcji lub odrzuceniu zadania.
- Adres użyty bez tokena sam się teraz objaśnia: adres HTTPS otwarty w przeglądarce pokazuje, skąd wziąć pełny adres URL, a portfele i aplikacje otrzymują to samo zdanie wraz z odpowiedzią 401.
- Wallet RPC ostrzega, że dane portfela mogą być nieaktualne, gdy Nethermind nadrabia zaległości w łańcuchu lub od utworzenia ostatniego bloku minęło ponad 36 sekund.
- Synchronizacja wykonawcza nie zgłasza już „Zsynchronizowano”, gdy najnowszy blok jest stary. Pokazuje wiek najnowszego bloku i sugeruje sprawdzenie klienta konsensusu.
- Dziennik usługi zlicza żądania odrzucone z powodu brakującego lub błędnego tokena, nie zapisując adresu, którego próbowano.`,
    fr_FR: `RPC de portefeuille est plus facile à trouver et indique plus fidèlement s’il est prêt.

- L’interface RPC de portefeuille s’appelle désormais RPC de portefeuille (jeton requis), sa description indique que ses adresses nécessitent votre jeton, et chaque adresse se termine par un texte de substitution qui nomme l’action URL RPC de portefeuille, où vous obtenez l’URL complète. L’action se trouve dans un nouveau groupe Portefeuille et mentionne MetaMask et Rabby.
- Une tâche signale l’action URL RPC de portefeuille après l’installation, après la mise à jour vers cette version et après une restauration depuis une sauvegarde. Elle disparaît lorsque vous lancez l’action ou que vous l’ignorez.
- Une adresse utilisée sans le jeton s’explique désormais d’elle-même : ouverte dans un navigateur, une adresse HTTPS indique où obtenir l’URL complète, et les portefeuilles et applications reçoivent la même phrase avec la réponse 401.
- Le RPC de portefeuille signale que les données du portefeuille peuvent être obsolètes pendant que Nethermind rattrape la chaîne ou si le dernier bloc date de plus de 36 secondes.
- Synchronisation d’exécution n’affiche plus « Synchronisé » lorsque le bloc le plus récent est ancien. Elle indique l’âge du bloc le plus récent et suggère de vérifier le client de consensus.
- Le journal du service compte les requêtes refusées pour un jeton absent ou incorrect, sans enregistrer l’adresse essayée.`,
  },
  migrations: { up: async () => {}, down: IMPOSSIBLE },
})
