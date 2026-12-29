# Architekturgrundlage

## 1. Produktvision & Zielsetzung

Eine selbst gehostete, offline-fähige Web-App (PWA) zum unkomplizierten Aufteilen gemeinsamer Ausgaben im Freundes- und Bekanntenkreis – ohne Registrierung, ohne zentrale Nutzerkonten und ohne Einsicht des Servers in die Inhalte.

Ein geteilter Link dient gleichzeitig als Einladung und kryptografischer Schlüssel (**„Link is the Password“**). Im Mittelpunkt stehen kurzlebige gemeinsame Unternehmungen (Urlaube, Wochenendtrips, Events) sowie langfristige, niedrigfrequente Kassen (z. B. regelmäßige Stammtisch- oder Kneipenrunden).

---

## 2. Architektur-Leitprinzipien

1. **Radikale Einfachheit:** Jede Funktion, Ansicht und technische Komponente muss ihren Platz gegen das Risiko zusätzlicher Komplexität rechtfertigen. Der 90-%-Alltagsfall bestimmt das Design.
2. **Hohe Robustheit im Alltag:** Zuverlässigkeit im wackeligen Mobilfunknetz, im Flugmodus, auf älteren Geräten und unter iOS-PWA-Einschränkungen hat Vorrang vor Komfort-Features wie Echtzeit-Live-Updates.
3. **Local-First:** Der lokale Gerätespeicher ist die primäre Arbeitsbasis. Die App startet, zeigt Daten an und nimmt Eingaben jederzeit ohne Netzwerkverbindung entgegen.
4. **Zero-Knowledge-Server („Blind Peer“):** Der Server dient ausschließlich als verschlüsselter Synchronisationspuffer und Ausfallschutz gegen lokalen Browser-Datenverlust. Klartext-Daten (Gruppennamen, Personen, Beträge, Beschreibungen) verlassen das Endgerät niemals unverschlüsselt.
5. **Langfristige Datenkompatibilität:** Neuere App-Versionen müssen historische Daten dauerhaft lesen können, sodass auch mehrjährige Gruppen über Software-Updates hinweg funktionsfähig bleiben.

---

## 3. Fachliches Domänenmodell & Funktionsgrenzen

* **Gruppen & Währung:** Jede Gruppe besitzt genau **eine feste Währung**.
* **Teilnehmer:** Teilnehmer werden frei als einfache Namen innerhalb der Gruppe angelegt – unabhängig davon, ob die jeweilige Person den Gruppenlink bereits geöffnet hat.
  * Jede Person mit Zugriff auf eine aktive Gruppe ist selbst Teilnehmer und ordnet sich auf ihrem Gerät rein lokal genau einem aktiven Teilnehmer zu (bei Gruppenanlage oder beim ersten Öffnen eines geteilten Links).
  * Teilnehmer besitzen stabile interne Identitäten, sodass Umbenennungen bestehende Einträge nicht beschädigen.
  * Das Löschen eines Teilnehmers ist nur zulässig, solange dieser an keinem Eintrag beteiligt ist.
  * Es gilt eine pragmatische Obergrenze für die maximale Teilnehmerzahl pro Gruppe (als Schutz für Bedienung und Datengröße).
* **Einträge (Ausgaben & Ausgleichszahlungen):**
  * **Ausgaben:** Enthalten Betrag, Beschreibung, Datum, Zahler und Aufteilung. Standardmäßig gilt ein Zahler und gleichmäßige Aufteilung auf frei wählbare Teilnehmer; abweichende Aufteilungen (z. B. exakte Beträge oder Anteile) sind optional zugänglich, ohne die Standard-Eingabe zu überladen.
  * **Mehrere Zahler:** Das Datenmodell sieht mehrere Zahler pro Ausgabe von Beginn an vor; die Benutzeroberfläche bedient im Grundausbau bewusst nur den Standardfall eines einzelnen Zahlers.
  * **Ausgleichszahlungen:** Zahlungen zwischen Teilnehmern zum (Zwischen-)Ausgleich von Schulden sind ein eigenständiges Konzept, damit Salden ohne Löschen von Historie auf Null gebracht werden können.
  * **Exakte Geldbeträge:** Alle Geldbeträge werden ausschließlich in ganzzahligen kleinsten Währungseinheiten (z. B. Cent) ohne Fließkomma-Arithmetik verarbeitet; Rundungsreste werden deterministisch verteilt, sodass jedes Gerät identische Salden berechnet.
* **Kennzahlen & Schuldenausgleich (Grundausbau):**
  * **Gesamtausgaben:** Die App weist die Gesamtausgaben der Gruppe aus. Ausgleichszahlungen fließen explizit **nicht** in die Gesamtausgaben ein.
  * **Minimaler Schuldenausgleich:** Die App berechnet stets die minimale Anzahl erforderlicher Ausgleichszahlungen innerhalb der Gruppe.
* **Fehlerkorrektur:** Das Löschen von Einträgen bietet eine unmittelbare, kurzfristige „Rückgängig“-Möglichkeit. Es gibt keinen Papierkorb und keine einsehbare Änderungshistorie.

---

## 4. Sicherheits-, Vertrauens- & Datenschutzmodell

* **Zugang ohne Accounts:** Besitz des Gruppenlinks berechtigt zum vollständigen Zugriff auf die Gruppe. Das Geheimnis wird über den Link transportiert, ohne jemals an den Server übermittelt zu werden.
* **Freundeskreis-Prinzip:** Alle Besitzer eines Gruppenlinks sind technisch gleichberechtigt (Lesen, Anlegen, Bearbeiten, Löschen, Weitergeben). Es existieren keine Rollen, Administratoren, Lese-Links oder Ausschlussmechanismen.
* **Pragmatisches Zero-Knowledge:** Sämtliche fachlichen Inhalte werden Ende-zu-Ende-verschlüsselt, bevor sie das Gerät verlassen. Technische Metadaten auf dem Server (z. B. Aktivitätszeitpunkt einer anonymen Gruppe, ungefähre Eintragsmenge, Verbindungsdaten) werden bewusst akzeptiert.
* **Offene Instanz mit technischen Leitplanken:** Jeder mit Zugang zur Instanz darf ohne Zugangsbeschränkung neue Gruppen anlegen. Zum Schutz der Instanz vor unbegrenztem Datenwachstum gelten technische Leitplanken:
  * strikte technische Größenbegrenzungen pro einzelner Anfrage/Übertragung (abgeleitet aus dem Datenmodell und der Teilnehmer-Obergrenze),
  * ein konfigurierbares technisches Event-Limit pro Gruppe (standardmäßig aktiv, optional deaktivierbar): Bei Erreichen des Limits werden keine weiteren Änderungen angenommen und die Gruppe geht in den Nur-Lesen-Zustand über,
  * vorgelagertes Rate-Limiting in der Betriebsinfrastruktur (z. B. am Reverse Proxy).
* **Schutz vor Script-Injection (XSS):** Da geheime Gruppenschlüssel im Browser gespeichert werden, dürfen keinerlei externe oder konfigurierte Texte (insbesondere Betreiber-Ankündigungen oder Nutzereingaben) als ausführbares HTML interpretiert werden.
* **Strikte Single-Origin-Bindung:** Jede Instanz bildet mit dem von ihr ausgelieferten Client eine geschlossene Einheit. Der Client kommuniziert ausschließlich mit dem eigenen Origin (kein Cross-Origin-Zugriff auf fremde Instanzen); der Server härtet dies zusätzlich über restriktive Sicherheits-Header ab, sodass im Browser gespeicherte Geheimnisse nicht an fremde Server abfließen können.

---

## 5. Synchronisation, Offline-Verhalten & Gruppen-Lebenszyklus

* **Sync-Modell:** Asynchroner, bedarfsorientierter Abgleich (beim Öffnen, bei Rückkehr in die App, nach eigenen Eingaben sowie manuell auslösbar). Keine dauerhaft offenen Push- oder Echtzeit-Verbindungen.
* **Vollständige Offline-Erstellung:** Sowohl neue Einträge als auch brandneue Gruppen können vollständig offline angelegt und später synchronisiert werden.
* **Konfliktlösung:**
  * Unabhängige neue Einträge werden konfliktfrei zusammengeführt.
  * Jeder Eintrag wird bei Änderungen als unteilbare Einheit betrachtet (verhindert inkonsistente Mischzustände zwischen Betrag und Aufteilung).
  * Bei paralleler Offline-Bearbeitung desselben Eintrags gilt **Last-Write-Wins nach Server-Eingangsreihenfolge** – deterministisch auf allen Geräten und unabhängig von verstellten Geräteuhren.
* **Automatische Bereinigung (Inaktivitäts-Ablauf):** Der Server entfernt Gruppen automatisch nach einem konfigurierbaren Zeitraum ohne Aktivität. Eine Funktion zum serverseitigen Löschen einer Gruppe für alle Teilnehmer existiert nicht; Nutzer entfernen Gruppen lediglich aus ihrer lokalen Übersicht.
* **Verbindlicher Gruppen-Lebenszyklus (Client-Sicht):**

| Zustand | Bedeutung | Verhalten beim Server-Kontakt |
| :--- | :--- | :--- |
| **Lokal (ausstehend)** | Offline neu erstellt, noch nie synchronisiert | Erstellt die Gruppe erstmals auf dem Server und wechselt zu *Aktiv* |
| **Aktiv** | Mindestens einmal erfolgreich synchronisiert | Regulärer Abgleich; fehlt die Gruppe auf dem Server, Wechsel zu *Abgelaufen* |
| **Abgelaufen (Nur Lesen)** | War früher aktiv, wurde serverseitig bereinigt oder hat das konfigurierte Event-Limit erreicht | Kein Sync und keine Bearbeitung mehr; lokal dauerhaft weiter lesbar |
| **Nicht gefunden** | Link erstmals geöffnet, Server kennt Gruppe nicht | Klarer Hinweis auf mögliche Ursachen (ungültiger Link, abgelaufen oder Ersteller noch offline) inkl. Möglichkeit zur erneuten Prüfung |

* **Schutz vor „Zombie-Gruppen“:** Der Server unterscheidet strikt zwischen der erstmaligen Anlage einer neuen Gruppe und dem Ergänzen bestehender Gruppen. Abgelaufene Gruppen werden durch späte Offline-Änderungen niemals stillschweigend neu erzeugt.
* **Transparenz beim Teilen im Offline-Zustand:** Die App stellt sicher, dass Nutzer eine lokal neu erstellte, noch nicht synchronisierte Gruppe nicht unbemerkt teilen, ohne dass der fehlende Abgleich erkennbar oder abgefangen ist.

---

## 6. Oberflächen-, Plattform- & Nutzungsprinzipien

* **Mobile-First & Einheits-Layout:** Primär für einhändige Smartphone-Bedienung (iOS & Android, im Browser und als installierte PWA) entworfen. Auf dem Desktop wird dasselbe schlanke Layout zentriert dargestellt.
* **Lokale Gruppenverwaltung & Gerätewechsel:**
  * Jedes Gerät speichert geöffnete Gruppenlinks lokal in einer Übersicht („Deine Gruppen“) – dies löst zugleich das Plattformverhalten installierter iOS-PWAs beim Neustart ohne URL-Fragment.
  * Für Gerätewechsel oder Zweitgeräte steht eine schlanke, einmalige Export-/Import-Funktion der gespeicherten Gruppenlinks bereit (ohne dauerhafte geräteübergreifende Synchronisation).
* **Internationalisierung (i18n):**
  * Standardsprache ist **Englisch**.
  * Sämtliche Oberflächentexte sind sauber über Sprachdateien ausgelagert, um weitere Sprachen (z. B. Deutsch, Französisch, Italienisch, Spanisch) mit minimalem Aufwand zu ergänzen.
  * Das Layout nutzt richtungsneutrale Ausrichtung, sodass eine spätere Unterstützung von Rechts-nach-Links-Sprachen (RTL) rein über Sprachkonfiguration möglich bleibt.
  * Zahleneingaben akzeptieren unabhängig von der eingestellten Sprache sowohl Punkt als auch Komma als Dezimaltrenner.
* **Stille PWA-Updates:** Neue App-Versionen werden im Hintergrund geladen und spätestens beim nächsten Öffnen ohne manuellen Nutzereingriff aktiv.

---

## 7. Betriebsmodell, Konfiguration & Betreiber-Kommunikation

* **Konfiguration:** Alle Betriebsparameter (z. B. Inaktivitäts-Ablaufzeit, Event-Limit pro Gruppe, Ankündigungstext, bevorzugte Standardwährungen) sind über Umgebungsvariablen steuerbar. Für potenziell sensible Konfigurationswerte gilt die Konvention, diese alternativ auch aus Dateien einlesen zu können.
* **Datenhaltung:** Schlanke, dateibasierte SQLite-Persistenz als Standard für unkomplizierten Betrieb und einfache
  Backups; optional anbindbares PostgreSQL-Backend über dieselbe gekapselte Speicherschnittstelle für horizontale
  Skalierung.
* **Instanz-Metadaten & Betreiber-Ankündigungen:**
  * Über einen öffentlichen Metadaten-Endpunkt stellt die Instanz betriebsrelevante, nicht-sensitive Parameter bereit: eine optionale Betreiber-Ankündigung als Banner am oberen Bildschirmrand (z. B. für geplante Wartungsfenster), die priorisierte Währungsliste für neue Gruppen, optionale rechtliche Links sowie die konfigurierten Instanz-Limits (Inaktivitäts-Ablaufzeit und Event-Limit pro Gruppe).
  * Das Banner unterstützt eine streng sichere, rudimentäre Textformatierung (Fett, Kursiv, Web-Links) ohne HTML-Ausführung, ist wegklickbar (bezogen auf die jeweilige Nachricht) und wird im Offline-Modus niemals als veraltete Warnung festgehalten.
  * Die bevorzugten Währungen werden dagegen lokal gecacht, sodass sie auch beim Offline-Erstellen neuer Gruppen sofort zur Verfügung stehen.

---

## 8. Abgrenzung: Anti-Goals & v1-Scope

### 8.1 Dauerhafte Anti-Goals (Grundsatzentscheidungen)

* **Keine Nutzerkonten, kein Login, kein Passwort-Reset** und keine dauerhafte geräteübergreifende Synchronisation der Gruppenliste.
* **Keine Rollen, Berechtigungen, Lese-Links oder Nutzer-Ausschlüsse** innerhalb einer Gruppe.
* **Kein reines P2P (WebRTC)** ohne Server-Puffer und **keine Live-/Push-Verbindungen** (WebSockets/SSE) für Echtzeit-Updates.
* **Keine Multi-Währungs-Unterstützung** innerhalb einer Gruppe.
* **Keine Datei-Anhänge / Belegfotos.**
* **Keine Kategorien und Budgets.**
* **Keine Abrechnungs-Exporte** (PDF, CSV, formatierter Messenger-Text) – die App selbst dient als Referenz.
* **Kein Papierkorb und kein vollständiges Änderungsprotokoll** (nur direktes Rückgängig nach dem Löschen).
* **Kein serverseitiges „Gruppe für alle löschen“.**
* **Kein separates Desktop-Layout.**
* **Kein instanzübergreifender Client und keine Föderation** (auch Domain-Umzüge bestehender Instanzen sind kein Anwendungsfall der App).

### 8.2 Bewusst nicht im Grundausbau (v1 – architektonisch offen gehalten)

* **Weiterführende Auswertungen und Diagramme** (über die Gesamtausgaben hinaus, z. B. Ausgaben pro Person oder zeitlicher Verlauf – später rein clientseitig aus den bestehenden Daten ableitbar).
* **Mehrere Zahler in der Benutzeroberfläche** (im Datenmodell bereits ab v1 vorgesehen).
* **Aktive Sprachpakete für Rechts-nach-Links-Sprachen (RTL)** (durch richtungsneutrale Layouts vorbereitet).

---

## 9. Bewusste Trade-offs & akzeptierte Risiken

* **Kein Schutz gegen Verlust des Links oder böswillige Gruppenmitglieder:** Wer den Link verliert (und lokal löscht), verliert den Zugang dauerhaft; wer ihn teilt, gewährt Vollzugriff.
* **Unwiederbringliches Löschen nach Ablauf des Rückgängig-Fensters:** Versehentlich gelöschte Einträge müssen nach dem Verstreichen der kurzen Rückgängig-Option neu erfasst werden.
* **Seltener Änderungsverlust bei echter Offline-Kollision:** Bearbeiten zwei Personen offline exakt denselben Eintrag, überschreibt die später beim Server eintreffende Version die frühere vollständig.
* **Keine Unterscheidung zwischen „abgelaufen“ und „ungültig“ für Erstbesucher:** Da der Server abgelaufene Gruppen rückstandslos löscht, lässt sich bei erstmaligem Öffnen nicht zwischen abgelaufenem Link, Tippfehler und noch nicht synchronisierter Offline-Gruppe unterscheiden.
* **Clients sind kein Server-Backup:** Ein versehentlicher Datenverlust auf dem Server versetzt bestehende Gruppen auf den Endgeräten in den Nur-Lesen-Zustand („Abgelaufen“); Datensicherung des Servers bleibt Aufgabe des Betreibers.
