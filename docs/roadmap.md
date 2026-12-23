# Roadmap & Projektstatus

Dieses Dokument hält erledigte Meilensteine, den aktuellen Fokus, bekannte Probleme und den exakten nächsten Schritt fest. Jede offene Teilaufgabe ist so geschnitten, dass sie in einem eigenen, frischen Chat umgesetzt und lokal getestet werden kann.

---

## Aktueller Fokus & Exakter nächster Schritt

* **Aktuelle Phase:** Phase 1 – Spezifikation & Fundament
* **Nächster Schritt (nächster Chat):** **Schlankes UI-/Screen-Konzept & Interaktionsflüsse (`docs/ui.md`)** festhalten – *inkl. Lebenszyklus-Hinweisen, Undo, Teilen im Offline-Status und Announcement-Banner*.
---

## Meilensteine (v1 – Grundausbau)

### Phase 1: Spezifikation & Projekt-Setup
* [x] Arbeitsweise & Snapshot-Workflow definieren (`docs/00_Arbeitsweise.md`, `scripts/snapshot.sh`)
* [x] Architekturgrundlage & Anti-Goals abnehmen (`docs/architecture.md`)
* [x] Tech-Stack, Datenmodell, Krypto & Sync-Protokoll spezifizieren (`docs/protocol.md`)
* [ ] Schlankes UI-/Screen-Konzept & Interaktionsflüsse festhalten (`docs/ui.md`) – *inkl. Lebenszyklus-Hinweisen, Undo, Teilen im Offline-Status und Announcement-Banner*
* [ ] Projekt-Grundgerüst aufsetzen (Verzeichnisstruktur, Build, Linting, Test-Setup)

### Phase 2: Blind-Peer-Backend
* [ ] Speicherschnittstelle & dateibasierte Persistenz implementieren (inkl. Inaktivitäts-Bereinigung)
* [ ] HTTP-API für verschlüsselte Gruppen/Events (inkl. strikter Unterscheidung Neuanlage vs. Update, Request-Größenlimit, Idempotenz)
* [ ] Konfiguration über Umgebungsvariablen (`*_FILE`-Support) & dynamischer Announcement-Endpunkt

### Phase 3: Client-Kernlogik (UI-unabhängig & voll testbar)
* [ ] Krypto-Modul (URL-Fragment-Parsing, Schlüsselableitung, Ver-/Entschlüsselung)
* [ ] Domänenlogik: exakte Cent-Arithmetik, deterministische Rundung, Gesamtausgaben (ohne Ausgleichszahlungen) & minimaler Schuldenausgleich
* [ ] Lokaler Speicher, Offline-Outbox & Sync-Engine inkl. der vier Gruppen-Lebenszyklus-Zustände

### Phase 4: PWA-Oberfläche & Integration
* [ ] App-Shell, Mobile-First-Layout (richtungsneutral für späteres RTL) & i18n-Grundgerüst (Standard: Englisch + mind. Deutsch)
* [ ] Lokale Gruppenübersicht („Deine Gruppen“) inkl. Link-Export/-Import für Gerätewechsel
* [ ] Gruppenansicht: Teilnehmerverwaltung, Ausgaben & Ausgleichszahlungen erfassen/bearbeiten/löschen (inkl. direktem Rückgängig), Ausgleichsansicht & Gesamtausgaben
* [ ] Teilen-Dialog (inkl. QR-Code & Transparenz bei noch nicht synchronisierter Gruppe) sowie sicher geparstes, wegklickbares Announcement-Banner
* [ ] PWA-Offline-Härtung (Service Worker, stille Updates, Flugmodus- & iOS-Homescreen-Tests)

### Phase 5: Betrieb & Release v1
* [ ] Container-Build (einzelnes leichtgewichtiges Image) & Konfigurations-/Reverse-Proxy-Dokumentation (`README.md`)
* [ ] End-to-End-Abnahme aller Kern- und Randfälle (Offline-Erstellung, Ablauf/Read-Only, Konflikt-Auflösung, Link-Transfer)

---

## Bekannte Bugs & Offene Punkte

* *WAL-Konfiguration in SQLite* - derzeit unklar, die vorgeschlagene WAL-Konfiguration vollumfänglich greift. Bei der Implementierung drauf achten, sonst erstmal ignorieren.

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Zusätzliche Datenbank-Backends (z. B. PostgreSQL über die gekapselte Speicherschnittstelle)