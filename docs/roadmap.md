## Aktueller Fokus & Exakter nächster Schritt

* **Aktuelle Phase:** Phase 4 – PWA-Oberfläche & Integration
* **Aktive Notebook-Quellen:** `snapshots/meta.md` + `snapshots/spec_ui.md` + `snapshots/web_core_api.md` + `snapshots/web_ui_shared.md` + `snapshots/web_ui_focus.md`
* Gruppenansicht (Teilpaket B2): Ausgleichszahlungs-Sheet (`SettlementSheet`, frei & vorausgefüllt aus Salden-Tab, Bearbeiten, Read-Only, Löschen) sowie Undo-Snackbar für beide Sheets (`ExpenseSheet` & `SettlementSheet`) in `GroupScreen.tsx`

---

## Meilensteine (v1 – Grundausbau)

### Phase 1: Spezifikation & Projekt-Setup
* [x] Arbeitsweise & Snapshot-Workflow definieren (`docs/ARBEITSWEISE.md`, `scripts/snapshot.sh`)
* [x] Architekturgrundlage & Anti-Goals abnehmen (`docs/architecture.md`)
* [x] Tech-Stack, Datenmodell, Krypto & Sync-Protokoll spezifizieren (`docs/protocol.md`)
* [x] Schlankes UI-/Screen-Konzept & Interaktionsflüsse festhalten (`docs/ui.md`) – *inkl. Lebenszyklus-Hinweisen, Undo, Teilen im Offline-Status und Announcement-Banner*
* [x] Projekt-Grundgerüst aufsetzen (Verzeichnisstruktur, Build, Linting, Test-Setup)

### Phase 2: Blind-Peer-Backend
* [x] Speicherschnittstelle & dateibasierte Persistenz implementieren (inkl. Inaktivitäts-Bereinigung)
* [x] HTTP-API für verschlüsselte Gruppen/Events (inkl. strikter Unterscheidung Neuanlage vs. Update, Request-Größenlimit, Idempotenz)
* [x] Konfiguration über Umgebungsvariablen & dynamischer Announcement-Endpunkt

### Phase 3: Client-Kernlogik (UI-unabhängig & voll testbar)
* [x] Krypto-Modul (URL-Fragment-Parsing, Schlüsselableitung, Ver-/Entschlüsselung)
* [x] Domänenlogik: exakte Cent-Arithmetik, deterministische Rundung, Gesamtausgaben (ohne Ausgleichszahlungen) & minimaler Schuldenausgleich
* [x] Lokaler Speicher, Offline-Outbox & Sync-Engine inkl. der vier Gruppen-Lebenszyklus-Zustände

### Phase 4: PWA-Oberfläche & Integration
* [x] App-Shell, Mobile-First-Layout (richtungsneutral für späteres RTL) & i18n-Grundgerüst (Standard: Englisch + mind. Deutsch)
* [x] Lokale Gruppenübersicht („Deine Gruppen“) inkl. Link-Export/-Import für Gerätewechsel
* [x] Teilnehmer-Identitäts-Axiom (Spec & Core/Anlage): Pflicht-Identität bei Gruppenanlage, Wegfall von `lastUsedPayerId`
* [x] Gruppenansicht (Teilpaket A): „Wer bist du?“-Modal, Tabs (Ausgaben & Salden), Gesamtausgaben & Gruppen-Einstellungen/Teilnehmerverwaltung
* [x] Gruppenansicht (Teilpaket B1): Ausgaben-Sheet (Erfassen, Bearbeiten, Read-Only, Löschen inkl. Split-Modi `equal`/`exact`/`shares` & Betragsvalidierung) + Integration in `GroupScreen`
* [ ] Gruppenansicht (Teilpaket B2): Ausgleichszahlungs-Sheet (frei & vorausgefüllt aus Salden-Tab, Bearbeiten, Read-Only, Löschen) sowie Undo-Snackbar für beide Sheets
* [ ] Teilen-Dialog (inkl. QR-Code & Transparenz bei noch nicht synchronisierter Gruppe) sowie sicher geparstes, wegklickbares Announcement-Banner
* [ ] PWA-Offline-Härtung (Service Worker, stille Updates, Flugmodus- & iOS-Homescreen-Tests)

### Phase 5: Betrieb & Release v1
* [ ] Container-Build (einzelnes leichtgewichtiges Image) & Konfigurations-/Reverse-Proxy-Dokumentation (`README.md`)
* [ ] End-to-End-Abnahme aller Kern- und Randfälle über die E2E-Suite (Offline-Erstellung, Ablauf/Read-Only, Konflikt-Auflösung, Undo, Link-Transfer)

---

## Bekannte Bugs & Offene Punkte

* **Auswahl-Menü Währung ist unintuitiv**: Suche und Währungsliste sind zwei optisch getrennte Elemente.
  Besser wäre es, Suche und Liste optisch und funktional zu einem Element zusammenzufassen. Verschiedene Ideen dazu (schließen sich tw. aus):
  * Idee: Währungsauswahl ist ein Dropdown-Menü, das durchsucht werden kann
  * Idee: Die Liste kommt zuerst, das Suchfeld ist Teilelement der Liste
  * Idee: Erstes Element im Ergebnis der Währungssuche sollte per Enter ausgewählt werden können
  * Alles unter Wahrung der Barrierefreiheit
* "Das bin ich"-Button überbetont: Bei mehreren Teilnehmern steht das einzelne "Du" dem mehrfach vorkommenden "Das bin ich" gegenüber.
  Abgesehen davon, dass die Formulierung verwirrend ist ("Das bin ich" kann auch als Information und nicht als Aktion interpretiert werden)
  sind ist der Aktionswechsel im Vergleich zur relevanten information überbetont.
* **Import JSON komprimieren**: Das Import-JSON wird aktuell mit allen Whitespaces erstellt. Da es sich hier nur um ein Transfer-Format handelt, dass normalerweise kein Mensch lesen muss,
  könnte man sich überlegen, die Whitespaces zugunsten einer kleineren Datei / Zwischenablage wegzulassen.
* **currency-Definitionen nötig?** Aktuell definieren wir unterstütze Währungen hartkodiert im Client. Ist das nötig? Gibt es nicht eine entsprechende Browser API?

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Sinnvolle Log-Einträge für die jeweiligen Log Level / Access Logs für das Backend
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Zusätzliche Datenbank-Backends (z. B. PostgreSQL über die gekapselte Speicherschnittstelle)
* [ ] Schneller 1-Tap-Zahlerwechsel im Ausgaben-Formular (z. B. Chips/Leiste mit „Du“ vorne für bequemes Erfassen fremder Belege)
* [ ] `selfParticipantId` in den Import-/Export mit aufnehmen