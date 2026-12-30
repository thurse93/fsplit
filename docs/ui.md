# UI-/Screen-Konzept & Interaktionsflüsse

Dieses Dokument spezifiziert die Benutzeroberfläche, Screen-Architektur, Interaktionsflüsse und UI-Leitplanken von
**fsplit** (Grundausbau v1). Es baut verbindlich auf `docs/architecture.md` und `docs/protocol.md` auf.

---

## 1. Layout-Prinzipien & App-Shell

* **Mobile-First & Einheits-Layout:** Primär für einhändige Smartphone-Bedienung entworfen. Auf Smartphones nutzt die
  App die volle Viewport-Breite; auf Tablets und Desktop wird derselbe Content-Container zentriert auf maximal
  **`512 px`** (`max-w-lg`) begrenzt und dezent vom Außenbereich abgegrenzt. Es gibt kein separates Desktop-Layout.
* **Flache Hierarchie:** Keine App-weite Bottom-Tabbar. Es existieren lediglich zwei Navigationsebenen (Startseite ↔
  geöffnete Gruppe) sowie modale Bottom-Sheets für Formulare und Einstellungen.
* **Daumen-Zone:** Navigation, Titel und Status liegen oben im kompakten Sticky-Header. Die primäre Schreibaktion
  (`+ Neue Gruppe` auf der Startseite, `+` in der Gruppenansicht) liegt unten auf der `end`-Seite in der Daumen-Zone
  (oberhalb der Safe-Area).
* **Announcement-Banner:** Falls vom Server geliefert, erscheint es ganz oben im `512 px`-Container oberhalb des Headers
  und **scrollt mit dem Seiteninhalt weg** (nicht sticky).
* **Optionaler Betreiber-Footer:** Sind über `GET /api/v1/meta` Betreiber-Links (`legal.privacyUrl` oder
  `legal.imprintUrl`) konfiguriert, erscheint ganz unten auf der Startseite unterhalb von `<main>` ein schmaler,
  **nicht-stickyer Footer** (mit ausreichend Abstand zum FAB bzw. zur Safe-Area). Ohne konfigurierte Links wird kein
  Footer gerendert.

---

## 2. Screen- & Dialog-Inventar

| Typ              | Ansicht / Overlay                           | Aufgabe                                                                                                                                           |
|:-----------------|:--------------------------------------------|:--------------------------------------------------------------------------------------------------------------------------------------------------|
| **Screen**       | **Startseite („Deine Gruppen“)**            | Liste lokal gespeicherter Gruppen, „Neue Gruppe“, „Gruppe per Link öffnen“, Zugang zu App-Einstellungen, optionaler Betreiber-Footer              |
| **Screen**       | **Gruppenansicht**                          | Hauptarbeitsbereich mit 2 Tabs (*Ausgaben* & *Salden*)                                                                                            |
| **Screen**       | **Link-Status-Screen**                      | Dedizierte Ansicht bei Erstaufruf für `not_found`, Offline-Erstaufruf oder ungültige/unbekannte Links                                             |
| **Bottom-Sheet** | **Neue Gruppe**                             | Gruppenname, Währung, eigenen Namen und weitere Teilnehmer (insgesamt mind. 2) anlegen                                                            |
| **Bottom-Sheet** | **Gruppe per Link öffnen**                  | Vollständigen Gruppenlink direkt in der App einfügen und öffnen (insbesondere für iOS-PWAs ohne Link-Capturing)                                   |
| **Bottom-Sheet** | **Ausgabe erfassen / bearbeiten**           | Ausgabe (`expense`) anlegen, bearbeiten, im `expired`-Zustand lesen oder löschen                                                                  |
| **Bottom-Sheet** | **Ausgleichszahlung erfassen / bearbeiten** | Ausgleichszahlung (`settlement`) vorausgefüllt oder frei erfassen, bearbeiten oder löschen                                                        |
| **Bottom-Sheet** | **Teilen-Dialog**                           | Gruppenlink kopieren, System-Share, QR-Code + Offline-/Sync-Hinweise                                                                              |
| **Bottom-Sheet** | **Gruppen-Einstellungen**                   | Gruppe umbenennen, eigene Identität & Teilnehmer verwalten, Gruppe lokal entfernen                                                                |
| **Bottom-Sheet** | **App-Einstellungen & Gerätewechsel**       | Sprache wählen, Link-Export/-Import (Datei & Zwischenablage), „Über fsplit“ (Version, Quellcode, Open-Source-Lizenzen, optionale Betreiber-Links) |
| **Dialog**       | **Identitäts-Auswahl („Wer bist du?“)**     | Verbindliche Zuordnung der eigenen Person beim Öffnen einer aktiven Gruppe ohne gültige lokale Identität                                          |
| **Dialog**       | **Entfernen bestätigen**                    | Expliziter Bestätigungsdialog vor dem lokalen Entfernen einer Gruppe                                                                              |

---

## 3. Startseite („Deine Gruppen“), Neue Gruppe & Gerätewechsel

### 3.1 Startseite („Deine Gruppen“)

* **Header:** App-Titel `fsplit` auf der `start`-Seite, ein einzelnes Einstellungen-Icon (`⚙`) auf der `end`-Seite.
* **Gruppenliste:**
    * Sortiert nach `lastOpenedAt` absteigend (zuletzt geöffnete Gruppe oben).
    * Jede Zeile zeigt Gruppenname und Währungscode (z. B. `EUR`).
    * **Status-Hinweis nur bei Abweichung:** Synchronisierte aktive Gruppen tragen kein Badge. Sonderzustände zeigen
      eine dezente Statuszeile:
        * `Nur lokal` (bzw. `Nur lokal · X ausstehend`) bei `local_pending`
        * `X ausstehend` bei ungesendeten Offline-Änderungen einer `active`-Gruppe
        * `Abgelaufen · Nur Lesen` bei `expired`
    * **Kein Löschen auf der Startseite:** Kein Swipe-to-Delete und kein Lösch-Icon in der Liste, um versehentlichen
      Schlüsselverlust zu verhindern. Das Entfernen aus der lokalen Liste liegt geschützt in den Gruppen-Einstellungen.
* **Primäraktion:** Prominenter **`+ Neue Gruppe`**-Button (dynamisch sticky) unten auf der `end`-Seite.
* **Dezente Sekundäraktion unter der Liste:** Schlichter Ghost-Button **„Gruppe per Link öffnen“** (ohne Rahmen, mind.
  `44 px` Höhe) direkt unter dem letzten Listeneintrag – plattformneutral auf allen Geräten.
* **Empty State (keine lokalen Gruppen):** Kurzer Erklärtext (*„Ausgaben teilen ohne Account – der Gruppenlink ist dein
  Schlüssel.“*), primärer Button **„Neue Gruppe erstellen“**, sekundärer Outline-Button **„Gruppe per Link öffnen“** und
  tertiärer Text-Button **„Gruppen von anderem Gerät importieren“**.
* **Optionaler Betreiber-Footer (Datenschutz & Impressum):** Wird ausschließlich gerendert, wenn `GET /api/v1/meta`
  mindestens eine gültige `http:`/`https:`-URL für `legal.privacyUrl` oder `legal.imprintUrl` liefert (private Instanzen
  ohne Konfiguration bleiben unverändert ohne Footer).
    * Zeigt eindeutig beschriftete Links (**Datenschutz** / **Impressum**; EN: **Privacy** / **Legal notice**) als
      reguläre `<a href="…" referrerPolicy="no-referrer">`-Links **ohne** `target="_blank"` (in installierten mobilen
      PWAs öffnen externe Domains/Subdomains automatisch im nativen In-App-Browser-Overlay bzw. Custom Tab mit eigenem
      Schließen-Button).
    * Ist der schwebende **`+ Neue Gruppe`**-FAB sichtbar, hält zusätzlicher unterer Abstand den Footer am Seitenende
      zuverlässig frei.

### 3.2 Bottom-Sheet „Neue Gruppe“

* **Felder:**
    1. **Gruppenname** *(Pflicht, 1–100 Zeichen, Fokus beim Öffnen)*
    2. **Währung** *(Pflicht, ISO-4217)*: Kompaktes Auswahlfeld im Formular (zeigt Code + lokalisierten Namen;
       Vorauswahl ist der erste gültige Code aus den über `GET /api/v1/meta` konfigurierten bzw. lokal in `appState`
       gecachten häufigen Währungen wie `USD`, `EUR`, `GBP`, `CHF`, …; setzt `minorUnitDigits` automatisch) mit dezentem
       Hinweis *„Kann nach dem Erstellen nicht geändert werden.“*.
         * **In-Sheet-Auswahlansicht (Drill-In):** Tipp/Klick auf das Auswahlfeld wechselt innerhalb desselben
           Bottom-Sheets in eine Währungsauswahl-Ansicht (`← Währung wählen`, ohne Formular-Footer, kein Nested Scroll;
           alle bisherigen Formulareingaben bleiben erhalten).
         * **Suche & Liste als eine Einheit (WAI-ARIA Combobox):** Fixiertes Suchfeld über der scrollbaren Liste (leere
           Suche: *Häufige Währungen* oben, darunter *Alle Währungen* aus der vom Browser unterstützten ISO-4217-Liste;
           aktive Suche: gefilterte Trefferliste mit automatisch aktiv markiertem erstem Treffer). Navigation per `↑`/
           `↓`, direkte Übernahme des aktiven Eintrags per `Enter` oder Tipp/Klick. `←` oder `Escape` kehren ohne
           Änderung zum Formular zurück und setzen den Fokus auf das Auswahlfeld (erst ein weiteres `Escape` schließt
           das gesamte Sheet).
    3. **Dein Name** *(Pflicht, 1–60 Zeichen)*: Legt automatisch den ersten Teilnehmer der Gruppe an und speichert
       dessen ID lokal als `selfParticipantId`.
    4. **Weitere Teilnehmer** *(Pflicht, mindestens 1 weiterer Teilnehmer; insgesamt 2–32 Teilnehmer inkl. eigenem
       Namen)*: Eingabezeile (`Name` + Enter/`+`). Angelegte Personen erscheinen als Zeilen mit Entfernen-Button.
* **Ablauf nach „Erstellen“:**
    * Die Gruppe wird sofort lokal im Zustand `local_pending` gespeichert (inkl. `group.init`, `participant.upsert`
      -Events in der Outbox sowie gesetzter `selfParticipantId`) und die Gruppenansicht geöffnet – funktioniert auch
      vollständig offline.
    * Das *Neue Gruppe*-Sheet und die Startseite starten dabei **keinen** eigenen Hintergrund-Sync vor dem
      Routenwechsel; die geöffnete Gruppenansicht übernimmt unmittelbar nach dem Öffnen ihren regulären Initial-Sync
      (`POST /api/v1/groups`, siehe Abschnitt 6.6).
    * Solange noch keine Einträge existieren, zeigt der Tab *Ausgaben* eine kompakte Startkarte mit **„Gruppe teilen“**
      (inkl. Hinweis bei `local_pending`) sowie dem **`+`-Button** für die erste Ausgabe.

### 3.3 Bottom-Sheet „App-Einstellungen & Gerätewechsel“

Erreichbar über `⚙` im Header der Startseite, gegliedert in zwei Abschnitte:

1. **Sprache:** Direkte Auswahl der Oberflächensprache (`appState.locale`; Standard bei Erststart: Browser-Sprache falls
   unterstützt, sonst Englisch; v1: Englisch & Deutsch).
2. **Gerätewechsel (Gruppenlinks übertragen):**
    * **Sicherheitshinweis:** *„Der Export enthält die geheimen Schlüssel deiner Gruppen. Übertrage ihn nur direkt auf
      dein eigenes Gerät.“*
    * **Exportieren** *(erzeugt das versionierte `fsplit-links`-JSON mit `origin` inkl. optionaler `selfParticipantId`
      je Gruppe)*:        * **Als Datei speichern** (`.json`)
        * **In Zwischenablage kopieren** (mit kurzem Bestätigungs-Feedback)
        * *(Kein QR-Code für den Multi-Gruppen-Export im Grundausbau.)*
    * **Importieren:**
        * **Datei auswählen** (`.json`)
        * **Text einfügen** (Textarea / Zwischenablage)
    * **Validierung & Rückmeldung:** Strikte Prüfung von Schema, Version, Secret-Syntax und
      `origin === window.location.origin`.
      Bei Erfolg klare Zusammenfassung (*„3 Gruppen importiert, 1 bereits vorhanden“*), sofortige lokale Aktualisierung
      der Gruppenliste
      und regulärer Sync der neu ergänzten Gruppen im Lifecycle der Startseite (siehe Abschnitt 6.6);
      bei Abweichung oder defekter Datei vollständige Ablehnung mit konkreter Inline-Fehlermeldung.
      Kann eine Export-Liste nicht gelesen oder ein Import nicht atomar gespeichert werden, bleibt der bisherige lokale
      Zustand unverändert und die bestehende Feedbackfläche zeigt eine lokalisierte Fehlermeldung. Dabei wird weder ein
      Export-Erfolg noch ein Import-Erfolg gemeldet.
3. **Über fsplit:**
    * **App-Info:** Name (`fsplit`), Build-Version (zur Build-Zeit eingebettet, daher auch offline sichtbar; Standard
      `dev`) und dezentes Lizenz-Badge (`MIT`).
    * **Quellcode:** Regulärer Link auf das Projekt-Repository (`https://github.com/thurse93/fsplit`, mit
      `referrerPolicy="no-referrer"`).
    * **Open-Source-Lizenzen:** Aktionszeile mit Vorwärts-Chevron (`ChevronForward`), die innerhalb desselben
      Bottom-Sheets per **Drill-In** (analog zur Währungsauswahl: `← Open-Source-Lizenzen`, `fullHeight`, `Escape` kehrt
      zuerst zu den Einstellungen zurück) den Inhalt von `/THIRD_PARTY_NOTICES.txt` per Lazy-Fetch lädt und als
      umbrochenen Monospace-Block (`<pre>`) im aktiven Light-/Dark-Theme darstellt. Die Datei wird vom Service Worker
      precached (offline lesbar); im lokalen Dev-Modus ohne Build-Asset erscheint statt HTML-Fallback ein kurzer
      Hinweis.
    * **Optionale Betreiber-Links:** Falls `legal.privacyUrl` oder `legal.imprintUrl` konfiguriert sind, werden
      **Datenschutz** und **Impressum** hier zusätzlich barrierefrei mit regulärem `≥ 44 px`-Touch-Ziel gespiegelt
      (gleiche Link-Semantik wie im Startseiten-Footer: kein `target="_blank"`, `referrerPolicy="no-referrer"`).

### 3.4 Bottom-Sheet „Gruppe per Link öffnen“

Erreichbar über den dezenten Button **„Gruppe per Link öffnen“** unter der Gruppenliste bzw. im Empty State der
Startseite:

* **Eingabefeld:** Einzelnes URL-Eingabefeld (`type="url"`, `inputmode="url"`, Fokus beim Öffnen) mit Platzhalter
  `https://…/#v1.…` und aktivem Button **„Öffnen“** (kein separater Zwischenablage-Button, damit iOS keinen zusätzlichen
  System-Bestätigungsdialog auslöst).
* **Validierung (Komplett-Links, „Spät warnen, früh entwarnen“):**
    * Akzeptiert ausschließlich vollständige `http:`/`https:`-Links (`https://<host>/#v1.<secret>`), keine isolierten
      Fragmente.
    * Prüft strikt `origin === window.location.origin`, das Vorhandensein eines Fragments sowie die Protokollversion und
      Schlüssel-Syntax über den Gruppenlink-Parser.
    * Fehler erscheinen konkret inline unter dem Feld (`aria-invalid="true"`, `aria-describedby`, `role="alert"`) und
      verschwinden beim Weiterbearbeiten sofort.
* **Ablauf nach „Öffnen“:** Schließt das Sheet und navigiert direkt zur Gruppe (`onOpenGroup(secret)`). Damit greifen
  unverändert der normale Erstaufruf, der Link-Status-Screen (Offline/`404`) sowie der „Wer bist du?“-Dialog.

---

## 4. Gruppenansicht & Kern-Interaktionsflüsse

### 4.1 Gruppen-Header & Manueller Sync

Zweizeiliger, ruhiger Sticky-Header mit maximal zwei Aktions-Icons auf der `end`-Seite:

```text
[ ← ]  Urlaub in Italien 2026        [ ↗ ] [ ⚙ ]
       ↻ Synchronisiert
```

* **`start`-Seite:** Zurück-Button (`←`) zur Startseite.
* **Mitte:** Gruppenname (einzeilig mit Ellipsis) und darunter die **Sync-Status-Unterzeile**.
  Solange ein manueller Sync möglich ist (alle Zustände außer laufendem Sync und `expired`), bilden **Gruppenname und
  Sync-Status-Unterzeile gemeinsam ein zusammenhängendes Touch-Ziel (`≥ 44 px` Höhe)**. Ein Tipp auf diesen Titel-/Statusbereich stößt jederzeit einen manuellen Sync über den Sync-Lifecycle der
  Gruppenansicht an (kein Pull-to-Refresh in v1; Ablauf siehe Abschnitt 6.6). Die Überschriften-Semantik des
  Gruppennamens (`<h1>`) bleibt dabei vom interaktiven `<button>` getrennt (kein Heading-Element innerhalb von
  `<button>`).
* **`end`-Seite:** **Teilen-Icon (`↗`)** und **Gruppen-Einstellungen-Icon (`⚙`)**.

### 4.2 Lokale Identität („Das bin ich“) & „Wer bist du?“-Dialog

Es gilt das Grundprinzip, dass jede Person mit Zugriff auf eine aktive Gruppe selbst Teilnehmer ist. Jedes Gerät
speichert rein lokal in IndexedDB, welcher aktive Teilnehmer die eigene Person ist (`selfParticipantId` – ohne Einfluss
auf Protokoll, Sync oder Berechtigungen):

* **Bei Gruppenerstellung:** Durch das Pflichtfeld **„Dein Name“** im *Neue Gruppe*-Sheet unmittelbar und verbindlich
  gesetzt.
* **Verbindlicher „Wer bist du?“-Dialog:** Immer wenn eine nicht abgelaufene Gruppe (`status !== 'expired'`) geöffnet
  ist und `selfParticipantId` fehlt oder nicht mehr zu einem aktiven Teilnehmer gehört (z. B. Erstaufruf eines geteilten
  Links, Import ohne gespeicherte Identität, nach Remote-Löschung oder nachdem der eigene unreferenzierte Teilnehmer
  gelöscht wurde), erscheint ein modaler Dialog (`role="dialog"`, `aria-modal="true"`):
    * **Bestehenden Namen wählen:** Alle aktiven Teilnehmer zur direkten Auswahl (setzt lokal `selfParticipantId` und
      schließt den Dialog).
    * **Sich selbst neu hinzufügen:** Eingabefeld + Aktion, um sich direkt als neuen Teilnehmer anzulegen
      (`participant.upsert` + `selfParticipantId`). Ist das Limit von 32 aktiven Teilnehmern erreicht, ist das
      Hinzufügen deaktiviert und es bleibt nur die Auswahl bestehender Teilnehmer.
    * **Kein Überspringen:** Der Dialog lässt sich nicht per Backdrop-Klick oder `Escape` in die Gruppe hinein
      schließen; eine **„Zur Übersicht“**-Aktion ermöglicht jederzeit die Rückkehr zur Startseite.
    * **Ausnahme `expired`:** Abgelaufene Gruppen sind schreibgeschützt und öffnen direkt ohne Identitäts-Dialog.
* **Jederzeit umstellbar:** In den Gruppen-Einstellungen lässt sich die eigene Identität über das Auswahlfeld **„Du
  bist“** jederzeit auf einen anderen aktiven Teilnehmer umstellen (im Zustand `expired` ausgeblendet).
* **Standardzahler bei neuen Ausgaben:** „Bezahlt von“ ist immer mit `selfParticipantId` vorbelegt.

### 4.3 Tab 1: „Ausgaben“ (Standard-Tab)

* **Gesamtausgaben-Zeile:** Kompakte Kennzahl oben mit den Gesamtausgaben in der Gruppenwährung (summiert ausschließlich
  `expense`-Einträge, keine `settlement`-Einträge).
* **Chronologischer Feed:** Sortiert nach `date` absteigend (Tie-Breaker: `updatedAt` bzw. `seq` absteigend).
    * **Ausgabe (`expense`):** Beschreibung, lokalisiertes Datum, „Bezahlt von *Name*“ (bei abweichender Aufteilung
      kompakter Hinweis wie *„für 3 von 5“* oder *„ungleich“*) und Betrag auf der `end`-Seite (`tabular-nums`).
    * **Ausgleichszahlung (`settlement`):** Visuell klar von Ausgaben abgehoben (Transfer-Pfeil `Alex → Sam`, optionale
      Notiz, zurückhaltende Typografie/Farbgebung).
    * **Antippen:** Öffnet das jeweilige Bearbeiten-Sheet (im Zustand `expired` als schreibgeschützte Detailansicht
      ohne Annahme über die Ursache des Nur-Lesen-Zustands).
    * **Feed-Windowing:** Initial werden höchstens 100 Einträge gerendert. Am Listenende lädt ein barrierefreier Button
      **„Ältere Einträge anzeigen“** schrittweise jeweils bis zu 100 weitere Einträge nach (Touch-Ziel mindestens 44 px).
      Bei höchstens 100 Einträgen wird kein Button angezeigt. Beim Wechsel der Gruppe beginnt das Fenster wieder bei
      den neuesten 100 Einträgen; Gesamtausgaben und Salden berücksichtigen weiterhin alle Einträge.
* **Primäraktion:** Prominenter **`+`-Button** unten auf der `end`-Seite (im Zustand `expired` ausgeblendet).

### 4.4 Bottom-Sheet „Ausgabe erfassen / bearbeiten“

* **Standard-Felder (immer sichtbar):**
    1. **Betrag** – prominentes Eingabefeld mit Währungssymbol/-code (Details siehe Abschnitt 6.2).
    2. **Beschreibung** *(Pflicht, 1–200 Zeichen)*.
    3. **Bezahlt von** – kompakte Einzelauswahl (v1-UI bedient einen einzelnen Zahler; Vorbelegung stets
       `selfParticipantId` gemäß Abschnitt 4.2).
    4. **Datum** – vorbelegt mit heutigem lokalem Datum (`YYYY-MM-DD`), änderbar über nativen Date-Picker.
    5. **Aufgeteilt auf** – standardmäßig **`equal`** mit allen aktiven Teilnehmern vorausgewählt (einzeln per Tipp
       an-/abwählbar, mind. 1 Teilnehmer; Live-Anzeige des Anteils, z. B. *„je 15,17 €“*).
* **Erweiterte Aufteilung (Segmented Control im Split-Bereich):**
    * **Gleichmäßig (`equal`)** *(Standard)*
    * **Beträge (`exact`):** Betragseingabe pro Teilnehmer inkl. Live-Restbetragszeile (*„Noch 4,50 € übrig“*, *„2,00 €
      zu viel“* bzw. *„Passend ✓“*).
    * **Anteile (`shares`):** Ganzzahliges Gewicht pro Teilnehmer (`0` = nicht beteiligt, `1×`, `2×`, … per Stepper oder
      Direkteingabe) mit Live-Vorschau des deterministisch gerundeten Einzelbetrags.
* **Bearbeiten & Löschen:**
    * Beim Bearbeiten erscheint ein dezenter **„Löschen“**-Button. Antippen löscht den Eintrag sofort ohne
      Bestätigungs-Modal und löst den **Undo-Toast** (Abschnitt 5.3) aus.
    * **Vorwärtskompatibilität (mehrere Zahler):** Öffnet v1 eine Ausgabe aus einer späteren Version mit
      `payers.length > 1`, werden alle Zahler schreibgeschützt angezeigt und das Bearbeiten mit einem klaren Hinweis vor
      versehentlichem Überschreiben geschützt.

### 4.5 Tab 2: „Salden“ & Bottom-Sheet „Ausgleichszahlung“

* **Abschnitt 1 – Vorgeschlagene Ausgleichszahlungen (minimaler Schuldenausgleich):**
    * Bei ausgeglichener Gruppe: ruhiger Status *„Alle sind quitt.“*
    * Sonst pro Transfer eine Karte: **„Alex zahlt 22,75 € an Sam“** + Button **„Ausgleichen“** (im Zustand `expired`
      ausgeblendet).
    * Ein Tipp auf **„Ausgleichen“** öffnet das **Ausgleichszahlung-Sheet** vorausgefüllt (`Von`, `An`, `Betrag`,
      `Datum = heute`, optionale `Notiz`), damit Betrag (z. B. Teilzahlung) oder Notiz vor dem Speichern angepasst
      werden können – kein 1-Tap-Speichern.
    * Darunter eine sekundäre Aktion **„Eigene Ausgleichszahlung erfassen“** für freie Zahlungen.
* **Abschnitt 2 – Salden pro Teilnehmer:**
    * Liste aller aktiven Teilnehmer, sortiert nach Saldo absteigend (Gläubiger mit `+Betrag` oben, `0` in der Mitte,
      Schuldner mit `−Betrag` unten).
    * **Konflikt-Fallback:** Ein durch Offline-Konflikt als gelöscht markierter Teilnehmer, der noch in aktiven
      Einträgen vorkommt, bleibt in Salden und Einträgen sichtbar mit dem Zusatz *(entfernt)*.

### 4.6 Bottom-Sheet „Gruppen-Einstellungen“

Erreichbar über `⚙` im Gruppen-Header, gegliedert in drei Abschnitte:

1. **Gruppe:** Gruppenname ändern (`group.meta.update`, im Zustand `expired` schreibgeschützt), feste Währung nur
   lesbar.
2. **Teilnehmer (`X / 32`):**
    * **Eigene Identität („Du bist“):** Einzelnes Auswahlfeld (`<select>`) direkt am Anfang des Abschnitts mit allen
      aktiven Teilnehmern und dezentem Hinweis (*„Nur auf diesem Gerät – hebt deinen Saldo hervor und wählt dich als
      Zahler vor.“*). Ein Wechsel aktualisiert rein lokal `selfParticipantId` (nicht ersatzlos abwählbar; im Zustand
      `expired` ausgeblendet).
    * Neuen Teilnehmer hinzufügen (deaktiviert bei Erreichen von 32 aktiven Teilnehmern).
    * **Teilnehmerliste:** Zeigt ausschließlich das **`Du`**-Badge am aktuell gewählten Teilnehmer sowie pro Zeile
      Umbenennen (`participant.upsert` mit stabiler `participantId`) und Löschen – kein wiederholter Identitäts-Button
      pro Zeile.
    * **Löschen** gilt einheitlich für alle Teilnehmer (auch den eigenen): Es ist nur aktiv, solange der Teilnehmer an
      keinem aktiven Eintrag beteiligt ist (sonst deaktiviert mit Hinweis *„An Einträgen beteiligt“*).
      Wird der eigene unreferenzierte Teilnehmer gelöscht, wird `selfParticipantId` geleert und die Gruppenansicht
      öffnet wieder den **„Wer bist du?“-Dialog**.
3. **Gefahrenbereich:**
    * **„Gruppe von diesem Gerät entfernen“** (auch im Zustand `expired` verfügbar) öffnet immer einen expliziten
      **Bestätigungsdialog**:
        * Standard (`active`/`expired`): *„Die Gruppe wird nur aus deiner lokalen Übersicht entfernt. Ohne den
          Gruppenlink kannst du sie nicht erneut öffnen.“*
        * Bei `local_pending`: verschärfte Warnung (*„Diese Gruppe wurde noch nie synchronisiert. Wenn du sie jetzt
          entfernst, gehen alle Einträge endgültig verloren.“*).

---

## 5. Sonderzustände & Querschnittsfunktionen

### 5.1 Gruppen-Lebenszyklus & Link-Randfälle

| Zustand / Fall                                      | Header-Unterzeile                                                                 | Verhalten & Nutzerhinweis                                                                                                                                                                                                                                                                                                               |
|:----------------------------------------------------|:----------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **`local_pending`** *(offline erstellt)*            | `Nur lokal` bzw. `Nur lokal · X ausstehend`                                       | Voll bedienbar. Tipp auf den Titel-/Statusbereich im Header versucht `POST /api/v1/groups`. Beim Teilen greift die Offline-Warnung (5.2), beim lokalen Entfernen die Datenverlust-Warnung.                                                                                                                                              |
| **`active`** *(mind. 1× synchronisiert)*            | `Synchronisiert` · `Synchronisiere…` · `Offline` bzw. `Offline · X ausstehend` | Regulärer Sync (Öffnen, `visibilitychange`, `online`-Reconnect, nach Eingabe, manueller Tipp; siehe Abschnitt 6.6). Reguläre Netzwerk- und Sync-Fehler werden in v1 einheitlich als `Offline` (bei ungesendeten Änderungen als `Offline · X ausstehend`) angezeigt. Ein unerwarteter geworfener Lade-, Sync- oder Storage-Fehler zeigt zusätzlich `Fehlgeschlagen` und lässt den zuletzt gültigen lokalen Datenstand sichtbar. Bei `404` dauerhafter Wechsel zu `expired`. |
| **`expired`** *(serverseitig bereinigt oder Event-Limit erreicht)* | `Nur Lesen` | Keine weiteren Sync-Versuche. Info-Banner unter dem Header erklärt, dass die Gruppe wegen serverseitigem Ablauf oder erreichtem Event-Limit schreibgeschützt ist und lokale Einträge lesbar bleiben. `+`-Button und Ausgleichen-Buttons ausgeblendet; Einträge öffnen schreibgeschützt; Gruppenname/Teilnehmer gesperrt; lokales Entfernen bleibt möglich. |
| **`not_found`** *(Erstaufruf, Server `404`)*        | Eigener Screen                                                                    | Erklärt die drei möglichen Ursachen (ungültiger Link, abgelaufen, Ersteller noch offline). Aktionen: **„Erneut prüfen“** und **„Zur Übersicht“**. Wird nicht als aktive Gruppe gespeichert.                                                                                                                                             |
| **Erstaufruf offline / Netzwerkfehler**             | Eigener Screen                                                                    | Zeigt kein „Nicht gefunden“, sondern *„Keine Verbindung – Gruppe kann derzeit nicht geladen werden.“* + **„Erneut prüfen“** und **„Zur Übersicht“**.                                                                                                                                                                                    |
| **Ungültiger / nicht unterstützter Link**           | Eigener Screen                                                                    | Klare Meldung (*„Ungültiger Gruppenlink“* bzw. *„Nicht unterstützte Link-Version – bitte App aktualisieren“*). Aktion: **„Zur Übersicht“**.                                                                                                                                                                                             |
| **Nicht entschlüsselbare Events (Teil-Korruption)** | Regulärer Status (kein Abbruch)                                                   | Gruppe bleibt vollständig öffnbar und bedienbar. Unter dem Header erscheint ein **nicht-blockierender, wegklickbarer Warn-Banner** (`role="status"`), der informiert, dass einzelne beschädigte Einträge beim Abgleich übersprungen wurden.                                                                                             |
| **Beschädigte Gruppe / Ladefehler (`corrupted`)**   | Eigener Screen                                                                    | Wenn beim Erstaufruf kein gültiges `group.init` entschlüsselt werden kann oder beim Öffnen einer lokal gespeicherten Gruppe ein nicht behebbarer Lade-/Domänenfehler auftritt, zeigt die Ansicht statt Endlos-Loading den Status-Screen mit **„Erneut prüfen“** und **„Zur Übersicht“**.                                                |
### 5.2 Teilen-Dialog & Teilen im Offline-Status

* **Standard-Elemente im Teilen-Sheet:**
    * **Link kopieren** (inkl. kurzem *„Kopiert“*-Feedback und schreibgeschütztem Link-Feld als Fallback).
    * **System-Teilen** (`navigator.share`, nur sichtbar wenn vom Browser unterstützt).
    * **QR-Code** der Gruppen-URL (`https://<host>/#v1.<secret>`), direkt mit jeder Smartphone-Kamera scannbar.
    * Vertrauenshinweis: *„Jeder mit diesem Link kann die Gruppe sehen und bearbeiten.“*
* **Statusabhängige Transparenz:**
    * **`local_pending`:** Prominenter Warnkasten ganz oben im Sheet (*„Diese Gruppe ist noch nicht synchronisiert.
      Andere sehen ‚Gruppe nicht gefunden‘, bis dein Gerät einmal online war.“*) mit direktem Button **„Jetzt
      synchronisieren“** (wechselt bei Erfolg sofort auf `active` und blendet die Warnung aus). Kopieren/Teilen bleibt
      bewusst möglich, aber niemals unbemerkt.
    * **`active` mit ungesendeten Änderungen (`outbox > 0`):** Dezenterer Hinweis (*„X neue Änderungen sind noch nicht
      synchronisiert. Andere sehen den aktuellen Stand, sobald du wieder online bist.“*).
    * **`expired`:** Deutlicher, ursachenunabhängiger Hinweis auf den Nur-Lesen-Zustand und darauf, dass der Link auf dem
      Server eventuell nicht mehr verfügbar ist; QR-Code wird ausgeblendet.

### 5.3 Undo (Rückgängig beim Löschen)

* **Geltungsbereich:** Ausschließlich beim **Löschen** von Einträgen (`expense` und `settlement`). Kein Undo beim
  Bearbeiten, bei Gruppen-/Teilnehmer-Änderungen oder beim lokalen Entfernen einer Gruppe. Kein Redo.
* **Ablauf:** Löschen schreibt sofort `entry.delete` in die Outbox (keine blockierte Warteschlange). Ein Tipp auf
  **„Rückgängig“** erzeugt unmittelbar ein neues `entry.upsert`-Event mit dem gesicherten Snapshot des Eintrags.
* **Darstellung:** Schwebende Snackbar oberhalb der Safe-Area und des `+`-Buttons (`aria-live="polite"`), genau **1
  Slot** (neues Löschen ersetzt vorherigen Toast).
* **Text & Timing:** *„Ausgabe gelöscht“* bzw. *„Ausgleichszahlung gelöscht“* + Button **„Rückgängig“** + `×`.
  Anzeigedauer **8 Sekunden**, pausiert bei Maus-Hover oder Tastatur-Fokus.

### 5.4 Announcement-Banner

* **Bezug:** Dynamisch von `GET /api/v1/meta` (`Cache-Control: no-store`) beim App-Start, bei `visibilitychange` und bei
  `online`-Reconnect. Offline, bei Fehler oder wenn `announcement === null` wird kein Banner angezeigt.
* **Platzierung:** Kompakter Hinweisbalken ganz oben im `512 px`-Container oberhalb des Headers (auf Startseite und
  Gruppenansicht); scrollt normal mit dem Inhalt weg.
* **Sicheres Rendering:** Strikter Token-Parser ohne HTML-Interpretation ausschließlich für `**fett**`, `*kursiv*` und
  `[Label](url)` mit Schema-Whitelist (`https://`, `http://`; `target="_blank" rel="noopener noreferrer"`). Text bricht
  mehrzeilig um.
* **Ausblenden:** `×`-Button auf der `end`-Seite speichert `announcement.id` in `appState.dismissedAnnouncementId`.
  Ändert der Betreiber den Text (neuer Hash), erscheint das Banner automatisch wieder.

### 5.5 Instanz-Metadaten: Betreiber-Links (`legal`)

* **Bezug:** Gemeinsam mit Announcement und häufigen Währungen über `GET /api/v1/meta` (`Cache-Control: no-store`) beim
  App-Start, bei `visibilitychange` und bei `online`-Reconnect.
* **Kein IndexedDB-Caching:** Im Gegensatz zu den häufigen Währungen werden Betreiber-URLs nicht in `appState`
  persistiert (externe Seiten sind offline ohnehin nicht aufrufbar). Einmal in der laufenden Sitzung geladene Links
  bleiben bei einem späteren Offline-Refresh im Arbeitsspeicher erhalten.
* **Defensive Validierung:** Client-seitig werden ausschließlich gültige `http:`/`https:`-URLs akzeptiert (dieselbe
  Schema-Whitelist wie beim Announcement-Parser); ungültige oder fehlende Werte werden als `null` ignoriert.

---

## 6. UI-Leitplanken (Theme, Eingaben, Validierung, i18n, Barrierefreiheit & Sync-Lifecycle)

### 6.1 Visuelle Linie & Dark-Mode-First-Ausrichtung

* **Automatisches Theme:** Folgt ausschließlich der Systemeinstellung (`prefers-color-scheme`) über Tailwind `dark:`
  -Klassen – kein manueller Theme-Umschalter in v1.
* **Dark Mode als primärer Alltagsmodus:** Da der Dark Mode voraussichtlich häufiger genutzt wird, wird er gleichwertig
  bzw. vorrangig gestaltet: abgestufte dunkle Flächen statt reinem `#000000`, klare Abgrenzung von Karten und
  Bottom-Sheets über feine Rahmen/Flächenkontraste sowie entsättigte, augenschonende Statusfarben (Grün, Rot, Amber) mit
  vollem WCAG-AA-Kontrast.
* **Farbsemantik nie isoliert:** Guthaben (`+`), Schulden (`−`), Fehler und Warnungen kombinieren Farbe immer mit
  Vorzeichen, Icon oder Text.
* **Zahlen-Typografie:** Durchgehend `tabular-nums` für Beträge und Salden.

### 6.2 Zahlen-, Währungs- & Datumseingabe

* **Betragseingabe:** Textfeld mit `inputmode="decimal"` (bzw. `inputmode="numeric"` bei `minorUnitDigits === 0`).
  Akzeptiert unabhängig von der App-Sprache sowohl `.` als auch `,` als Dezimaltrenner.
* **Strikte Dezimaltrenner-Regel (Tausenderpunkt-Schutz):** Erlaubt sind ausschließlich Ziffern sowie maximal **ein**
  Dezimaltrenner (`.` oder `,`) mit höchstens `minorUnitDigits` Nachkommastellen – **keine** Tausendertrennzeichen.
  Abweichende Eingaben (z. B. `1.200,50` oder `1.200` bei EUR) werden nicht stillschweigend bereinigt oder
  abgeschnitten, sondern explizit als Fehler gemeldet (*„Maximal 2 Nachkommastellen – bitte ohne Tausenderpunkte
  eingeben“*).
* **Anzeige:** Beträge über `Intl.NumberFormat` mit `currencyCode` und `minorUnitDigits` aus `group.init`; Daten über
  `Intl.DateTimeFormat` auf Basis des lokalen Datumsstrings `YYYY-MM-DD`.

### 6.3 Validierung & Fehlerkommunikation in Sheets

Prinzip **„Spät warnen, früh entwarnen“**:

* **Aktiver Speichern-Button:** Primäre Aktionen („Speichern“, „Erstellen“, „Importieren“) bleiben aktiv (kein stummes
  `disabled`). Beim Auslösen werden alle Regeln geprüft; das Sheet scrollt automatisch zum ersten fehlerhaften Feld und
  fokussiert es.
* **Inline-Fehlermeldungen:** Jedes ungültige Feld erhält Fehlerrahmen, Icon und eine konkrete Meldung direkt darunter
  (z. B. *„Mindestens 1 weiterer Teilnehmer erforderlich“*, *„Betrag muss größer als 0 sein“*). Beim Korrigieren
  verschwindet der Fehler sofort live.
* **Bereichs-Fehler:** Feldübergreifende Prüfungen erscheinen direkt am betroffenen Abschnitt (z. B. Teilnehmerliste,
  Split-Bereich bei Abweichung in `exact`, Ausgleichszahlung bei identischem Zahler/Empfänger, Import-Dialog bei
  abweichendem `origin` oder defektem JSON).
* **Live-Hilfen:** Laufende Restbetrags-Anzeige beim `exact`-Split; Zeichenbegrenzung per `maxlength` (Gruppenname 100,
  Teilnehmer 60, Beschreibung/Notiz 200) mit dezentem Zähler ab ~80 % Auslastung.
* **Barrierefreiheit:** Fehlerfelder setzen `aria-invalid="true"` und `aria-describedby`; Bereichsfehler nutzen
  `role="alert"`.

### 6.4 Internationalisierung (i18n) & RTL-Kompatibilität

* **Sprachen in v1:** Englisch (Standard) und Deutsch. Sämtliche sichtbaren Texte, Platzhalter, Fehlermeldungen,
  Pluralformen und `aria-label`-Texte liegen vollständig in typisierten Sprachdateien (keine hardcodierten Strings in
  Komponenten).
* **RTL-Vorbereitung:** Strikte Nutzung logischer CSS-/Tailwind-Eigenschaften (`ps-*`, `pe-*`, `ms-*`, `me-*`,
  `start-*`, `end-*`, `text-start`, `text-end`). Richtungsgebundene Icons (Zurück-Pfeil, Transfer-Pfeil) spiegeln im
  RTL-Modus automatisch (`rtl:scale-x-[-1]`). Aktive RTL-Sprachpakete bleiben außerhalb von v1.
  * Ausnahme: Technische Felder mit erzwungenem `dir="ltr"` (z. B. URLs/Links) und deren Fade-Overlays dürfen physische Richtungen bzw. explizite rtl:-Gegensteuern verwenden, wenn das Spiegeln die Lesbarkeit verschlechtern würde.

### 6.5 Mobile- & PWA-Ergonomie

* **Touch-Ziele:** Mindestens `44 × 44 px` für alle interaktiven Elemente. **Einzige Ausnahme:** die kompakten Links im
  optionalen Betreiber-Footer auf der Startseite (`Datenschutz`/`Impressum`), da beide Links barrierefrei mit regulärem
  `≥ 44 px`-Touch-Ziel in den App-Einstellungen („Über fsplit“) gespiegelt sind.
* **Safe-Areas & Tastatur:** Berücksichtigung von `env(safe-area-inset-top/bottom)`. Bottom-Sheets nutzen dynamische
  Viewport-Höhen (`dvh`) mit fixierter Kopf-/Aktionsleiste und scrollbarem Formularbereich, sodass mobile
  Bildschirmtastaturen den Speichern-Button nicht verdecken.
* **Tastatur & Screenreader:** Semantische Landmarken (`header`, `main`, optional `footer` auf der Startseite) und
  Kontrast mindestens WCAG AA. Alle Sheets und Bestätigungsdialoge (`role="dialog"`/`alertdialog`, `aria-modal="true"`)
  führen eine Fokus-Trap mit Fokus-Wiederherstellung beim Schließen; bei verschachtelten Dialogen schließt `Escape`
  ausschließlich die oberste Ebene. Tab-Leisten folgen dem WAI-ARIA-Tabs-Muster (Roving `tabIndex`; Pfeiltasten, `Home`
  und `End` wechseln Tab und Fokus synchron).
* **Stille PWA-Updates:** Kein Update-Banner und kein manueller Reload-Dialog; neue Versionen werden beim App-Start
  sowie bei Rückkehr aus dem Hintergrund (`visibilitychange`) still geprüft, im Hintergrund geladen und spätestens beim
  nächsten App-Start aktiv.
* **Plattformneutrale PWA & Speicherpersistenz:** Kein aktiver Install-Nudge und kein iOS-Install-Banner (auf iOS sind
  Safari- und Homescreen-Speicher getrennt und Link-Capturing fehlt; Browser-Nutzung über geteilte Chat-Links bleibt
  dort gleichwertig).
  Beim App-Start fragt die App still `navigator.storage.persist()` an (Best-Effort ohne UI-Hinweis).

### 6.6 UI-Anbindung & Sync-Lifecycle

Da lokaler Speicher und Sync-Engine bewusst ohne globales Event- oder Subscription-System arbeiten (`docs/protocol.md`,
Abschnitt 8.1), steuert jeweils die **aktuell aktive Ansicht** (Startseite oder Gruppenansicht) ihren Datenabgleich im
eigenen Komponenten-Lifecycle:

* **Lokal-zuerst rendern (bekannte Gruppen) & Erstaufruf per Link:**
    * Lokal bereits bekannte Gruppen sowie die Gruppenliste der Startseite werden beim Öffnen zuerst aus IndexedDB
      gelesen (inkl. projiziertem Gruppenstand und `pendingCount`) und ohne Netzwerk-Wartezeit angezeigt.
    * Beim erstmaligen Öffnen eines lokal noch unbekannten Gruppenlinks (`#v1.<secret>`) lädt die Ansicht initial vom
      Server (`GET .../events?after=0`), legt die Gruppe bei Erfolg lokal ab und zeigt dann Gruppenansicht bzw. „Wer
      bist du?“-Dialog (bei `404` oder Offline-Fehler stattdessen den Link-Status-Screen).
* **Zentraler Sync-und-Reload-Pfad je aktiver Ansicht:** Jeder Sync-Trigger einer aktiven Ansicht (initiales Öffnen,
  `visibilitychange` bei Rückkehr in den Vordergrund, `online`-Event bei wiederhergestellter Netzwerkverbindung, eigene
  Schreibaktion, manueller Refresh im Header oder „Jetzt synchronisieren“ im Teilen-Dialog) läuft über denselben
  Sync-Handler der Ansicht:
    1. Bei `status === 'expired'` werden keine Netzwerkzugriffe mehr gestartet.
    2. Nach Abschluss des Syncs liest die aktive Ansicht den aktualisierten Zustand lokal aus IndexedDB neu ein (inkl.
       eventuellem Übergang auf `active` oder `expired`, sodass auch ein geöffnetes Teilen-Sheet unmittelbar den
       aktuellen Status widerspiegelt).
    3. Bei Netzwerkfehlern oder Offline-Zustand bleibt der lokale Stand sichtbar; Statuszeile und `pendingCount`
       spiegeln die ausstehenden Änderungen wider.
* **Verwerfen veralteter Durchläufe:** Wird eine Ansicht vor Abschluss eines Lade- oder Sync-Durchlaufs verlassen (z. B.
  Routenwechsel oder Wechsel auf eine andere Gruppe), werden ausstehende Ergebnisse verworfen und setzen keinen State
  mehr.
* **Klare Zuständigkeit bei Routenwechseln:** Eine Ansicht oder ein Sheet startet unmittelbar vor einem Routenwechsel
  keinen ungekoppelten Hintergrund-Sync für die Zielansicht – die Zielansicht übernimmt ihren Initial-Sync selbst.
  (Beispiele: Nach „Neue Gruppe erstellen“ synct die geöffnete Gruppenansicht; nach lokalem Entfernen einer Gruppe
  routet die App ohne Sync zurück zur Startseite.)
* **Eigene Schreibaktionen vs. rein lokale Änderungen (Gruppenansicht, Sheets & Undo):**
    * **Event-Schreibaktionen** (Gruppe umbenennen, Teilnehmer anlegen/umbenennen/löschen, Selbst-Anlage im „Wer bist
      du?“-Dialog, Ausgabe/Ausgleichszahlung anlegen, bearbeiten, löschen sowie „Rückgängig“ in der Undo-Snackbar)
      schreiben das Event sofort lokal in die Outbox, lösen **unmittelbar** ein lokales Neuladen der Gruppenansicht aus
      (sofortiges UI-Feedback ohne Netzwerk-Wartezeit) und stoßen anschließend den Sync-und-Reload-Pfad der
      Gruppenansicht an. Schnelle Folgen (z. B. Löschen → direktes Undo) serialisiert die `SyncEngine` intern. Wird der
      eigene unreferenzierte Teilnehmer gelöscht, leert die Aktion zusätzlich lokal `selfParticipantId`, sodass das
      sofortige Neuladen den „Wer bist du?“-Dialog wieder öffnet.
    * **Rein lokale Metadaten-Änderungen** (Auswahl eines bestehenden Teilnehmers im „Wer bist du?“-Dialog, Umstellen
      von „Du bist“ in den Gruppen-Einstellungen) aktualisieren nur den lokalen Zustand der Ansicht ohne Netzwerk-Sync.
* **Schutz offener Formulareingaben:** Läuft während eines geöffneten Formular-Sheets ein Sync durch (z. B. nach
  `visibilitychange`), aktualisiert die dahinterliegende Gruppenansicht ihren Zustand, ohne laufende Benutzereingaben im
  offenen Sheet zurückzusetzen.