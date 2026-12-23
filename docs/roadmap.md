## Aktueller Fokus & Exakter nächster Schritt

* **Aktuelle Phase:** Phase 4 – PWA-Oberfläche & Integration
* **Aktive Notebook-Quellen:** `snapshots/meta.md` + `snapshots/specs.md` + `snapshots/web_core_api.md` + `snapshots/web_ui.md`
* [ ] Gruppenansicht: Teilnehmerverwaltung, Ausgaben & Ausgleichszahlungen erfassen/bearbeiten/löschen (inkl. direktem Rückgängig nach dem Löschen), Ausgleichsansicht & Gesamtausgaben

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
* [ ] Gruppenansicht: Teilnehmerverwaltung, Ausgaben & Ausgleichszahlungen erfassen/bearbeiten/löschen (inkl. direktem Rückgängig nach dem Löschen), Ausgleichsansicht & Gesamtausgaben
* [ ] Teilen-Dialog (inkl. QR-Code & Transparenz bei noch nicht synchronisierter Gruppe) sowie sicher geparstes, wegklickbares Announcement-Banner
* [ ] PWA-Offline-Härtung (Service Worker, stille Updates, Flugmodus- & iOS-Homescreen-Tests)

### Phase 5: Betrieb & Release v1
* [ ] Container-Build (einzelnes leichtgewichtiges Image) & Konfigurations-/Reverse-Proxy-Dokumentation (`README.md`)
* [ ] End-to-End-Abnahme aller Kern- und Randfälle über die E2E-Suite (Offline-Erstellung, Ablauf/Read-Only, Konflikt-Auflösung, Undo, Link-Transfer)

---

## Bekannte Bugs & Offene Punkte

* **currency-Definitionen nötig?** Aktuell definieren wir unterstütze Währungen hartkodiert im Client. Ist das nötig? Gibt es nicht eine entsprechende Browser API?

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Access Logs für das Backend
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Zusätzliche Datenbank-Backends (z. B. PostgreSQL über die gekapselte Speicherschnittstelle)