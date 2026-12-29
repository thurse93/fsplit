* **Aktuelle Phase:** Abschluss v1
* **Aktive Notebook-Quellen:** `meta.md`, `specs.md`, `backend.md`, `web_core.md`
* **Exakter nächster Schritt:** WP-07 – Maximale Teilnehmerzahl auf 32 reduzieren und Storage-/API-/Client-Limits entsprechend nachziehen

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Priorität | Findings | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- | :--- | :--- |
| WP-07 | P1 | — | Ja – `docs/protocol.md` (§5, §6.3, §8.1), `docs/ui.md` (§3.2, §4.6) | — | Teilnehmerlimit auf 32 senken; Event-, Push-, Request- und Pull-Limits anpassen |
| WP-07A | P1 | — | Ja – `docs/protocol.md` (§7.1, §7.2) | WP-07 | Binäre Event-Speicherung (`BLOB`/`BYTEA`) und PostgreSQL-Schema-Härtung |
| WP-08 | P1 | F-09 | Ja – `docs/protocol.md` §4.2/§4.3 | WP-02 | Safe-Integer-Guards in Salden und Reducer |
| WP-09 | P1 | F-10 | Nein | — | PostgreSQL-Contract-Suite über Make-Target reproduzierbar ausführen |
| WP-10 | P1 | F-11 | Nein | WP-07 | Verbleibende Testlücken: 409, Netzabbruch, WebKit, SW-Update |
| WP-11 | P2 | F-13, F-14, F-16 | Nein | — | Doku-Widersprüche in `architecture.md`, `roadmap.md` und `ui.md` bereinigen |
| WP-12 | P2 | F-15 | Nein | — | Physische Gradient-Richtung in `ShareGroupSheet` durch logische ersetzen |

### Arbeitspakete

#### WP-07: Teilnehmerlimit auf 32 senken und API-/Client-Limits nachziehen
*(Priorität: P1 | Findings: —)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (§5, §6.3, §8.1) und `docs/ui.md` (§3.2, §4.6) auf die neuen Grenzwerte umstellen (plus Gegencheck `docs/architecture.md`).
- **Betroffene Dateien:**
  - Doku: `docs/protocol.md` (§5, §6.3, §8.1), `docs/ui.md` (§3.2, §4.6)
  - Produktion (Backend): `internal/server/groups.go` (`maxRequestBodyBytes`, `maxEventsPerPush`, `maxEventPayloadBytes`, `defaultListEventsLimit`, `maxListEventsLimit` inkl. Fehlertexte)
  - Produktion (Frontend): `web/src/domain/types.ts` (`MAX_ACTIVE_PARTICIPANTS`), `web/src/sync/apiClient.ts` (Push-Batch-Limits, Headroom-Kommentar, Pull-Default; Gegencheck `web/src/sync/engine.ts` und UI-Komponenten auf hartkodierte `50`)
  - Tests: `internal/server/*_test.go`, `web/src/domain/domain.test.ts`, `web/src/sync/sync.test.ts` (plus ggf. betroffene UI-Tests)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `backend`, `web_core`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: relevante Server-API-Tests (`internal/server/*_test.go`), `web/src/domain/domain.test.ts`, `web/src/sync/sync.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-07: Zur Entlastung von Datenbank, RAM und Missbrauchspotential reduzieren wir die maximale Teilnehmerzahl ohne Rückwärtskompatibilitäts-Altlasten von `50` auf `32` und ziehen alle gekoppelten API- und Client-Limits konsistent auf die mittlere Variante nach: `MAX_ACTIVE_PARTICIPANTS = 32`, `maxEventPayloadBytes = 8 KiB` (`8 << 10`), `maxEventsPerPush` / `MAX_EVENTS_PER_PUSH = 40`, `maxRequestBodyBytes = 128 KiB` (`128 << 10`), `MAX_PUSH_BODY_BYTES = 96 KiB` (`32 KiB` Headroom), `defaultListEventsLimit` / `maxListEventsLimit` / Client-Pull-Limit `= 200`. Passe zuerst `docs/protocol.md` und `docs/ui.md` an, danach `internal/server/groups.go`, `web/src/domain/types.ts`, `web/src/sync/apiClient.ts` (inkl. Prüfung auf etwaige hartkodierte `50`-Referenzen in UI/Sync) und aktualisiere alle Grenztests im Go- und Web-Test-Suite. Nicht Teil des Pakets: DB-Schema-Änderungen (z. B. `BLOB`/`BYTEA` für `payload`), Änderungen am Schuldenausgleichs-Algorithmus oder neue i18n-Keys.
- **Verifikation (Definition of Done):** `make format`, `make lint`, `make test-go`, `make test-web`, `make test-e2e`, `make build`. Angepasste/neue Grenztests decken `32`/`33` Teilnehmer, `8 KiB` Event-Payload, `40` Events pro Push, `128 KiB` Server-Body / `96 KiB` Client-Budget sowie `200` Pull-Limit ab.

#### WP-07A: Binäre Event-Speicherung (`BLOB`/`BYTEA`) & PostgreSQL-Schema-Härtung
*(Priorität: P1 | Findings: —)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (§7.1 SQLite-Schema und §7.2 PostgreSQL-Schema) auf binäre `iv`/`payload`-Spalten (`BLOB`/`BYTEA`) sowie die PostgreSQL-Schema-Details (`STORAGE EXTERNAL`, `COLLATE "C"`, `INCLUDE (seq)`, `SMALLINT`, Spalten-Alignment) aktualisieren.
- **Betroffene Dateien:**
  - Doku: `docs/protocol.md` (§7.1, §7.2)
  - Produktion (Backend): `internal/store/store.go` (`NewEvent`/`Event`: `IV` & `Payload` als `[]byte`), `internal/store/sqlite.go` (`BLOB`-Spalten), `internal/store/postgres.go` (`BYTEA`, `STORAGE EXTERNAL`, `COLLATE "C"`, `UNIQUE (group_id, event_id) INCLUDE (seq)`, `SMALLINT`, Alignment-Reihenfolge, `UNNEST`-Casts und `ListEvents`-Scan), `internal/server/groups.go` (dekodierte `[]byte` aus `validateIncomingEvents` direkt an `Store` durchreichen; bei `handleListEvents` per `base64.RawURLEncoding` kodieren)
  - Tests: `internal/store/contract_test.go`, `internal/store/sqlite_test.go`, `internal/store/postgres_test.go`, `internal/server/groups_test.go` (plus Gegencheck `internal/server/server_test.go` auf direkte `store.NewEvent`-Konstruktion)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `backend`
  - `web_core` / `web_ui_focus`: nicht benötigt (reines Backend-/Spec-Paket)
  - Manuell im Chat: `internal/store/contract_test.go`, `internal/store/sqlite_test.go`, `internal/store/postgres_test.go`, `internal/server/groups_test.go`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-07A (vor dem ersten Deployment, ohne Migrations-Altlasten): Wir optimieren das Datenbank-Schema für SQLite und PostgreSQL ohne jede Änderung am HTTP-Wire-Format oder Client. Aktualisiere zuerst `docs/protocol.md` (§7.1, §7.2) und setze dann um: (1) In `internal/store/store.go` werden `NewEvent.IV`, `NewEvent.Payload`, `Event.IV` und `Event.Payload` von `string` auf `[]byte` umgestellt; `internal/server/groups.go` reicht die in `validateIncomingEvents` bereits Base64URL-dekodierten Bytes direkt an den Store durch und kodiert sie in `handleListEvents` wieder mit `base64.RawURLEncoding`. (2) In `internal/store/sqlite.go` werden `events.iv` und `events.payload` als `BLOB` gespeichert. (3) In `internal/store/postgres.go` werden `events.iv` und `events.payload` als `BYTEA` gespeichert, `ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL` ergänzt (keine vergebliche TOAST-Kompression auf AES-GCM-Ciphertext), `group_id` und `event_id` mit `COLLATE "C"` versehen, der Unique-Index als `UNIQUE (group_id, event_id) INCLUDE (seq)` (Covering Index) definiert, `protocol_version` auf `SMALLINT` gesetzt, fixe 8-Byte-`BIGINT`-Spalten für sauberes Alignment nach vorne gestellt sowie `insertEventsIdempotentPG` (`UNNEST` mit `$4::smallint[]`, `$5::bytea[]`, `$6::bytea[]`) und `ListEvents` angepasst. Ergänze gezielte Schema-Checks in `sqlite_test.go` (`typeof(iv)='blob'`, `typeof(payload)='blob'`) und `postgres_test.go` (`pg_attribute.attstorage = 'e'` für `payload`, `COLLATE "C"`, Covering Index). Nicht Teil des Pakets: Schema-Migrationen für Bestandsdaten, Änderungen an `group_id`-Typ im `Store`-Interface, HOT-Update-/Partitionierungs-Tuning oder gebatchtes `DeleteExpiredGroups`.
- **Verifikation (Definition of Done):** `make format`, `make lint`, `make test-go` (inkl. PostgreSQL-Contract-Tests via `FSPLIT_TEST_POSTGRES_DSN` gegen `./scripts/dev-postgres.sh`), `make test-e2e`, `make build`. Neue Schema-Assertions in `sqlite_test.go` und `postgres_test.go` sind grün.

#### WP-08: Safe-Integer-Guards in Salden und Reducer
*(Priorität: P1 | Findings: F-09)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (Abschnitt 4.2/4.3) um die Safe-Integer-Grenze und das Fehlerverhalten ergänzen.
- **Betroffene Dateien:**
  - Produktion: `web/src/domain/balances.ts` (`calculateTotalExpenses`, `calculateBalances`, `calculateMinimalSettlements`), `web/src/domain/reducer.ts` (`projectGroupState`)
  - Doku: `docs/protocol.md` (§4.2, §4.3)
  - Tests: `web/src/domain/domain.test.ts`
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `web_core`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `web/src/domain/domain.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-08 (F-09): Hohe Summen können `Number.MAX_SAFE_INTEGER` überschreiten; `calculateMinimalSettlements` wirft dann `RangeError` und die Gruppe ist nicht mehr öffnbar. Ergänze Safe-Integer-Guards in `calculateTotalExpenses`/`calculateBalances` und einen definierten Domänenfehler in `projectGroupState`, statt ungefangen zu werfen. Dokumentiere die Grenze zuerst in `docs/protocol.md` §4.2/§4.3 und ergänze Tests in `web/src/domain/domain.test.ts`. Die UI-Fehlerbehandlung für Domänenfehler kommt aus WP-02; nicht Teil dieses Pakets: Umstellung der Arithmetik auf BigInt oder Änderungen an der Split-Logik.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make build`. Neue Tests: `domain.test.ts` → „rejects totals beyond Number.MAX_SAFE_INTEGER with domain error“, „projectGroupState does not throw RangeError on overflow“.

#### WP-09: PostgreSQL-Contract-Suite über Make-Target reproduzierbar ausführen
*(Priorität: P1 | Findings: F-10)*

- **Spec vor Code?:** Nein – `docs/protocol.md` §7.2 definiert PostgreSQL-Verhalten bereits; Tests sichern es ab.
- **Betroffene Dateien:**
  - Build/Betrieb: `Makefile` (neues Target `test-go-postgres`)
  - Doku: `README.md` (Testkommando dokumentieren)
  - Tests: keine Änderung; bestehende `internal/store/postgres_test.go` und `internal/store/contract_test.go` werden ausgeführt
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `backend`, `specs`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `internal/store/postgres_test.go`, `internal/store/contract_test.go`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-09 (F-10): Die PostgreSQL-Contract-Tests werden ohne `FSPLIT_TEST_POSTGRES_DSN` still übersprungen und sind nicht in den Standard-Workflow eingebunden. Ergänze im `Makefile` ein reproduzierbares Target `test-go-postgres`, das eine ephemere PostgreSQL-Instanz startet (oder eine vorhandene DSN nutzt), die Contract-Suite ausführt und aufräumt; dokumentiere es in `README.md`. Bestehende Tests in `internal/store/postgres_test.go`/`contract_test.go` bleiben die Verifikation. Nicht Teil des Pakets: CI-Konfiguration oder Schemaänderungen.
- **Verifikation (Definition of Done):** `make lint`, `make test-go`, `make test-go-postgres`. Bestehende Contract-Suite (`TestContract*`) läuft erstmals standardmäßig gegen PostgreSQL; keine neuen Testfälle erforderlich.

#### WP-10: Verbleibende Testlücken: 409-Konflikt, Netzabbruch, WebKit, SW-Update
*(Priorität: P1 | Findings: F-11)*

- **Spec vor Code?:** Nein – reine Test-/Tooling-Ergänzung; bestehende Specs bleiben unverändert.
- **Betroffene Dateien:**
  - Tooling: `web/playwright.config.ts` (WebKit-Projekt), `Makefile` (`setup` installiert WebKit)
  - Tests: `web/src/sync/sync.test.ts`, `web/src/pwa.test.ts`, `web/e2e/resilience.spec.ts` (neu)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `e2e`, `web_core`, `web_ui_shared`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `web/src/sync/sync.test.ts`, `web/src/pwa.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-10 (F-11): Es fehlen Tests für den 409-Konfliktpfad, Netzabbruch mitten im Sync, WebKit/Safari und SW-Updates. Ergänze in `sync.test.ts` einen 409-Test, in `pwa.test.ts` einen `visibilitychange`-Update-Check, in `web/e2e/resilience.spec.ts` einen Abbruch-/Recovery-Test und in `web/playwright.config.ts` ein WebKit-Projekt (inkl. `make setup` für WebKit). Nicht Teil des Pakets: Tests, die bereits in WP-02/WP-04/WP-05/WP-07 entstehen (korrupte Events, Fokus-Trap, Touch-Targets, Multi-Tab).
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make test-e2e`, `make build`. Neue Tests: `sync.test.ts` → „handles 409 group_conflict as conflict outcome“; `pwa.test.ts` → „checks for SW update on visibilitychange“; `resilience.spec.ts` → „recovers from aborted pull/append“; WebKit-Projekt führt bestehende Smoke-/Core-Journey-Tests aus.

#### WP-11: Doku-Widersprüche in `architecture.md`, `roadmap.md` und `ui.md` bereinigen
*(Priorität: P2 | Findings: F-13, F-14, F-16)*

- **Spec vor Code?:** Nein – die Doku-Korrektur ist das Paket selbst.
- **Betroffene Dateien:**
  - Doku: `docs/architecture.md` (§8.2), `docs/roadmap.md` (Phase 4), `docs/ui.md` (§5.1)
  - Produktion/Tests: keine
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: keine
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-11 (F-13, F-14, F-16): Drei Doku-Widersprüche: `architecture.md` §8.2 führt PostgreSQL als nicht-v1, `roadmap.md` Phase 4 erlaubt ein isoliertes Link-Fragment, und `ui.md` §5.1 nennt „Sync fehlgeschlagen“, obwohl der Code alle Fehler als „Offline“ zeigt. Korrigiere die drei Stellen so, dass sie den implementierten v1-Stand beschreiben; für F-16 wird bewusst die Doku an das aktuelle Verhalten angepasst (kein neuer `sync_failed`-Status). Keine Code- oder Teständerungen. Nicht Teil des Pakets: Produktentscheidung für einen eigenen Sync-Fehlerstatus (Post-v1).
- **Verifikation (Definition of Done):** Doku-Review der drei Abschnitte; kein Test-Target erforderlich (optional `make lint` als Sanity). Keine neuen Tests.

#### WP-12: Physische Gradient-Richtung in `ShareGroupSheet` durch logische ersetzen
*(Priorität: P2 | Findings: F-15)*

- **Spec vor Code?:** Nein – `docs/ui.md` §6.4 und `docs/protocol.md` §1.2 verlangen bereits logische CSS-Eigenschaften.
- **Betroffene Dateien:**
  - Produktion: `web/src/components/ShareGroupSheet.tsx` (Zeile 340)
  - Doku: keine
  - Tests: `web/src/components/rtlDirectionGuard.test.ts` (neu)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `spec_ui`, `web_ui_shared`, `web_ui_focus`
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="web/src/components/ShareGroupSheet.tsx"`
  - Manuell im Chat: keine (neue Testdatei)
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-12 (F-15): `ShareGroupSheet.tsx` verwendet mit `bg-linear-to-l` eine physische Gradient-Richtung und verstößt gegen die RTL-Vorgabe. Ersetze sie durch eine logische bzw. `rtl:`-fähige Richtung und ergänze einen Guard-Test, der physische Richtungsklassen in TSX-Komponenten verhindert (`rtl:`-Präfixe bleiben erlaubt). Keine Spec-Änderung nötig, da `docs/ui.md` §6.4 und `docs/protocol.md` §1.2 bereits logische CSS-Eigenschaften verlangen. Nicht Teil des Pakets: vollständiger RTL-Audit oder neue Sprachpakete.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make build`. Neuer Test: `rtlDirectionGuard.test.ts` → „no physical direction utilities in TSX components“.

---

## Abschnitt B: Architektur- & Wartbarkeits-Notizen für Post-v1

1. **Event-Schema und Validierung zentralisieren**
   - **Betroffene Stellen:** `web/src/domain/types.ts`, `web/src/domain/validation.ts`, `web/src/domain/reducer.ts`, `web/src/sync/engine.ts`, `docs/protocol.md` §3.2.
   - **Warum es später wehtut:** Multi-Payer-UI und neue Eventtypen müssen heute Typen, Validierung, Reducer und Pending-Overlay parallel erweitern; Drift zwischen Schema und Projektion ist vorprogrammiert.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Vor dem ersten Multi-Payer-UI-Paket eine zentrale Event-Schema-Tabelle/Validator-Schicht einführen, in der neue Eventtypen nur einmal registriert werden.

2. **i18n-Namespaces und Key-Parität für weitere Sprachen/RTL**
   - **Betroffene Stellen:** `web/src/i18n/en.ts`, `web/src/i18n/de.ts`, `web/src/i18n/core.ts`, `web/src/components/*`, `web/src/screens/*`.
   - **Warum es später wehtut:** Flache Keys ohne automatisierten Paritäts-/Plural-Test lassen Key-Drift und fehlende RTL-Texte erst beim Sprachpaket auffallen.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Beim ersten zusätzlichen Sprachpaket Namespaces, Key-Paritätstest und RTL-Lint-Guard einführen.

3. **Gemeinsame Gruppen-Index-Abstraktion für Link-Transfer und Link-Vault**
   - **Betroffene Stellen:** `web/src/storage/linkTransfer.ts`, `web/src/storage/db.ts`, `web/src/crypto/link.ts`, `docs/protocol.md` §8.3, `docs/roadmap.md` Backlog „Verschlüsselter Link-Vault“.
   - **Warum es später wehtut:** Der Vault braucht dieselbe Secret-Validierung, Gruppenliste und Merge-Logik wie Import/Export; zwei getrennte Pfade würden `selfParticipantId` und Metadaten unterschiedlich behandeln.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Vor dem Vault-Prototyp die Index-Operationen (list/merge/validate) aus `linkTransfer.ts` in ein eigenes Modul extrahieren.

4. **Sync-Engine in testbare Phasen zerlegen**
   - **Betroffene Stellen:** `web/src/sync/engine.ts` (`runSingleSyncCycle`), `web/src/sync/apiClient.ts`, `web/src/storage/db.ts`.
   - **Warum es später wehtut:** Pull, Push, Post-Pull, Statusübergänge und Fehlerklassifikation liegen in einem Pfad; Vault-Sync oder Hintergrund-Sync würden ihn weiter aufblähen und schwer isoliert testbar machen.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Nach v1 den Zyklus in kleine Phasen (pull/push/post-pull/status) zerlegen, bevor ein Vault- oder Hintergrund-Sync dazukommt.

5. **Inkrementelle Domänenprojektion für Auswertungen und große Gruppen**
   - **Betroffene Stellen:** `web/src/domain/reducer.ts` (`projectGroupState`), `web/src/domain/balances.ts`, `web/src/storage/db.ts`, `docs/roadmap.md` Backlog „Weiterführende Auswertungen & Diagramme“.
   - **Warum es später wehtut:** Jede Ansicht projiziert alle Events neu; mit „kein fachliches Limit“ für Einträge und späteren Diagrammen wird der Vollscan zum Performance-Engpass.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Vor den ersten Auswertungen einen inkrementellen Projektions-Cache oder materialisierten Gruppenstand in IndexedDB einführen.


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