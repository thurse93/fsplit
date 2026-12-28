## Aktueller Fokus & Exakter nächster Schritt

* **Aktuelle Phase:** Phase 5 – Betrieb & Release v1 (Nachtrag vor Release: Betreiber-Links, „Über fsplit“ & In-App-Lizenzen)
* **Aktive Notebook-Quellen:** `snapshots/meta.md`, `snapshots/specs.md`, `snapshots/backend.md`, `snapshots/web_ui_shared.md`, `snapshots/web_ui_focus.md`
* **Exakter nächster Schritt:** Teil A umsetzen – Backend (`FSPLIT_PRIVACY_URL`, `FSPLIT_IMPRINT_URL`, `legal` in `GET /api/v1/meta`), Build/PWA (`THIRD_PARTY_NOTICES.txt` in Precache & `navigateFallbackDenylist`, `__APP_VERSION__` in `web/vite.config.ts` & `Dockerfile`) sowie Client-Sync/Hooks (`announcement.ts`, `apiClient.ts`, `engine.ts`, `instanceMetaController.ts`, `useInstanceMeta.ts`) inkl. Go- & Vitest-Tests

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
* [x] Gruppenansicht (Teilpaket B2): Ausgleichszahlungs-Sheet (frei & vorausgefüllt aus Salden-Tab, Bearbeiten, Read-Only, Löschen) sowie Undo-Snackbar für beide Sheets
* [x] Teilen-Dialog (inkl. QR-Code & Transparenz bei noch nicht synchronisierter Gruppe) sowie sicher geparstes, wegklickbares Announcement-Banner
- [x] **PWA-Härtung (plattformneutral)**
  - **Manifest & Icons:** Web-App-Manifest (`web/vite.config.ts`) und App-Icons (`192×192`, `512×512`, `maskable`, Favicon, `apple-touch-icon`) vervollständigen – plattformneutral für Android WebAPK, Desktop und sauberes Homescreen-Icon ohne aktives iOS-Install-Banner.
  - **Service Worker & Offline-Precaching:** Vollständiges Precaching aller statischen Assets inkl. Offline-Kaltstart auf Hash-Links (`/#v1.<secret>`), strikter Ausschluss von `/api/*` und `/healthz`, `cleanupOutdatedCaches` sowie Prüfung der Cache-Header für `sw.js` (`Cache-Control: no-cache`).
  - **Speicher, Reconnect & stille Updates:** Stilles `navigator.storage.persist()` beim App-Start (Best-Effort), `window`-`online`-Trigger für Sync (`HomeScreen`, `GroupScreen`) und Announcement sowie stille SW-Update-Prüfung bei `visibilitychange` (ohne Banner/Reload-Dialog).
  - **Verifikation:** Playwright-E2E-Test gegen den Produktions-Build (SW-Registrierung, Offline-Reload, lokale Bearbeitung, Sync nach Reconnect).
- [x] **Gruppenlink direkt in der App öffnen** *(Konzept vor Umsetzung)*
  - Direkte Eingabe bzw. Einfügen eines Gruppenlinks (`https://<host>/#v1.<secret>` oder `#v1.<secret>`) innerhalb der App als pragmatischer Ausweg für fehlendes Link-Capturing in iOS-Homescreen-PWAs sowie In-App-Browser.
  - *Offener Konzeptpunkt:* Geeignete UI-Platzierung vor der Umsetzung klären und in `docs/ui.md` festhalten.
* [x] `selfParticipantId` in den Import-/Export mit aufnehmen

### Phase 5: Betrieb & Release v1
* [x] Backend-Logging & Datensparsamkeit (`FSPLIT_LOG_FORMAT`, stilles `INFO`, `WARN` für auffällige API-Fehler/Slow-Requests, `DEBUG`-Request-/Sync-Logs inkl. ephemerem Prozess-HMAC-Gruppen-Tag, Panic-Recovery, `/healthz`-`ERROR`, `http.Server.ErrorLog`)
* [x] Zusätzliche Datenbank-Backends (PostgreSQL über `pgx/v5` / `pgxpool`, `FSPLIT_SQLITE_PATH` & `FSPLIT_POSTGRES_*`, gemeinsame `Store`-Contract-Tests)
* [x] Multi-Stage-Container-Build (`Dockerfile`, `.dockerignore`, Distroless-Runtime, `-healthcheck`-Flag, OCI-Labels für `ghcr.io`)
* [x] Konfigurations-, Betriebs- & Reverse-Proxy-Dokumentation (`README.md`) inkl. LICENSE & Third-Party-Notices
* [x] End-to-End-Abnahme aller Kern- und Randfälle über die E2E-Suite (Offline-Erstellung, Ablauf/Read-Only, Konflikt-Auflösung, Undo, Link-Transfer)
* [ ] **Betreiber-Links, „Über fsplit“ & In-App-Lizenzen** *(Specs in `protocol.md`, `ui.md` & `README.md` aktualisiert)*
  * [ ] **Teil A (Backend, Build/PWA & Client-Sync):** `FSPLIT_PRIVACY_URL` & `FSPLIT_IMPRINT_URL` (Fail-Fast-Validierung + `legal` in `GET /api/v1/meta`), `THIRD_PARTY_NOTICES.txt` in Service-Worker-Precache & `navigateFallbackDenylist`, `__APP_VERSION__` im Frontend-Build (`web/vite.config.ts` & `Dockerfile`), Client-Validierung & `InstanceMetaController`/`useInstanceMeta` inkl. Go- & Vitest-Tests
  * [ ] **Teil B (UI, i18n & E2E):** Optionaler Betreiber-Footer (`AppShell`, `HomeScreen`), Abschnitt „Über fsplit“ & In-Sheet-Drill-In für `/THIRD_PARTY_NOTICES.txt` (`AppSettingsSheet`), i18n (`en.ts`, `de.ts`) sowie Playwright-E2E-Verifikation

---

## Bekannte Bugs & Offene Punkte

* (keine offenen Punkte)

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Schneller 1-Tap-Zahlerwechsel im Ausgaben-Formular (z. B. Chips/Leiste mit „Du“ vorne für bequemes Erfassen fremder Belege)
* [ ] **Verschlüsselte Link-Vault mit Recovery-Code (Wipe-/Multi-Device-Recovery):** Optionaler, clientseitig verschlüsselter Gruppen-Index auf dem Server,
  der sich über einen einzelnen Recovery-Code (z. B. im Passwortmanager) vollständig auf einem neuen oder geleerten Gerät rehydrieren lässt.
  *(Passkeys/WebAuthn PRF vorerst bewusst zurückgestellt, um keine Account-/WebAuthn-Komplexität einzuführen.)*
  Auch als Alternative für den bestehenden Import-Export??