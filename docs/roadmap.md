* **Aktuelle Phase:** Abschluss v1
* **Aktive Notebook-Quellen:** 
* **Exakter nächster Schritt:**

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Priorität | Findings | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- | :--- | :--- |
| WP-01 | P0 | F-01 | Ja – `docs/protocol.md` §5/§8.1 | — | Push-Batches am 256-KiB-Body-Limit ausrichten und 413 mit Batch-Split behandeln |
| WP-02 | P0 | F-02 | Ja – `docs/protocol.md` §8.1/§8.2, `docs/ui.md` §5.1 | WP-01 | Nicht entschlüsselbare Events isolieren; Gruppe bleibt öffnbar |
| WP-03 | P0 | F-03 | Ja – `docs/protocol.md` §8.1/§8.3 | WP-02 | Retrybares 404 für importierte, noch nicht angelegte Gruppen |
| WP-04 | P1 | F-04, F-12 | Ja – `docs/ui.md` §6.5 | — | Fokus-Trap/Escape im Bestätigungsdialog und Fokusführung der Tabs |
| WP-05 | P1 | F-05, F-06 | Nein | WP-04 | 44-px-Touch-Targets und Safe-Area-Padding des Sticky-Headers |
| WP-06 | P1 | F-07 | Nein | WP-05 | IdentityModal bei parallel gelöschtem Teilnehmer nicht blockieren |
| WP-07 | P1 | F-08 | Nein | WP-03 | `selfParticipantId` beim Öffnen einer Remote-Gruppe im Multi-Tab-Kontext erhalten |
| WP-08 | P1 | F-09 | Ja – `docs/protocol.md` §4.2/§4.3 | WP-02 | Safe-Integer-Guards in Salden und Reducer |
| WP-09 | P1 | F-10 | Nein | — | PostgreSQL-Contract-Suite über Make-Target reproduzierbar ausführen |
| WP-10 | P1 | F-11 | Nein | WP-07 | Verbleibende Testlücken: 409, Netzabbruch, WebKit, SW-Update |
| WP-11 | P2 | F-13, F-14, F-16 | Nein | — | Doku-Widersprüche in `architecture.md`, `roadmap.md` und `ui.md` bereinigen |
| WP-12 | P2 | F-15 | Nein | — | Physische Gradient-Richtung in `ShareGroupSheet` durch logische ersetzen |

### Arbeitspakete

#### WP-01: Push-Batches am 256-KiB-Body-Limit ausrichten und 413 behandeln
*(Priorität: P0 | Findings: F-01)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (Abschnitt 5 und 8.1) um das clientseitige Byte-Budget ergänzen.
- **Betroffene Dateien:**
  - Produktion: `web/src/sync/engine.ts` (`runSingleSyncCycle`, `pushBatchSize`), `web/src/sync/apiClient.ts` (`appendEvents`, neuer Serialisierungs-Helfer)
  - Doku: `docs/protocol.md` (§5, §8.1)
  - Tests: `web/src/sync/sync.test.ts`, `internal/server/groups_test.go`
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `web_core`, `backend`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `web/src/sync/sync.test.ts`, `internal/server/groups_test.go`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-01 (F-01): Der Client pusht Outbox-Events in Batches, die das serverseitige 256-KiB-Body-Limit überschreiten können; dadurch antwortet der Server mit 413 und der Sync bleibt dauerhaft stehen. Implementiere in `web/src/sync/engine.ts`/`apiClient.ts` ein serialisiertes Byte-Budget deutlich unter 256 KiB und behandle 413 durch Halbieren des Batches mit erneutem Versuch. Ergänze die Spec-Klarstellung in `docs/protocol.md` §5/§8.1 sowie Tests in `web/src/sync/sync.test.ts` und `internal/server/groups_test.go`. Nicht Teil des Pakets: Änderungen an der Server-Limitlogik selbst oder an anderen Sync-Fehlern.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make test-go`, `make build`. Neue Tests: `sync.test.ts` → „splits push batches below the 256 KiB body limit“, „halves batch and retries after 413“; `groups_test.go` → `TestAppendEventsRejectsBodyOver256KiB`.

#### WP-02: Nicht entschlüsselbare Events isolieren und Gruppe öffnbar halten
*(Priorität: P0 | Findings: F-02)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (Abschnitt 8.1/8.2) und `docs/ui.md` (Abschnitt 5.1) um den Umgang mit nicht entschlüsselbaren Events ergänzen.
- **Betroffene Dateien:**
  - Produktion: `web/src/sync/engine.ts` (`pullAll`, `decryptConfirmed`, `loadGroupState`), `web/src/storage/db.ts` (`applyPulledEvents`), `web/src/app.tsx` (`GroupRouteView.openGroup`), `web/src/screens/GroupScreen.tsx` (`syncAndReload`), `web/src/i18n/en.ts`, `web/src/i18n/de.ts`
  - Doku: `docs/protocol.md` (§8.1, §8.2), `docs/ui.md` (§5.1)
  - Tests: `web/src/sync/sync.test.ts`, `web/src/storage/storage.test.ts`, `web/e2e/corrupt-event.spec.ts` (neu)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `web_core`, `web_ui_shared`, `web_ui_focus`, `web_i18n`, `e2e`
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="web/src/screens/GroupScreen.tsx"`
  - Manuell im Chat: `web/src/sync/sync.test.ts`, `web/src/storage/storage.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-02 (F-02): Bestätigte, aber nicht entschlüsselbare Events werden heute vor der Entschlüsselung persistiert und machen die Gruppe dauerhaft unöffnbar. Stelle `pullAll`/`decryptConfirmed` so um, dass Events vor dem Persistieren validiert/entschlüsselt werden, ungültige Events übersprungen und `lastSyncedSeq` trotzdem fortgeschrieben wird; die UI zeigt einen nicht-blockierenden Warnzustand statt Endlos-Loading. Mache `GroupRouteView.openGroup` und `GroupScreen.syncAndReload` fehlerfest und dokumentiere das Verhalten zuerst in `docs/protocol.md` §8.1/§8.2 sowie `docs/ui.md` §5.1. Nicht Teil des Pakets: neues IndexedDB-Schema oder Quarantäne-Store.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make test-e2e`, `make build`. Neue Tests: `sync.test.ts` → „skips undecryptable confirmed events and advances lastSyncedSeq“, „surfaces corrupt event warning without bricking group“; `storage.test.ts` → „does not persist undecryptable events as confirmed“; `corrupt-event.spec.ts` → „group remains openable with corrupt event“.

#### WP-03: Retrybares 404 für importierte, noch nicht angelegte Gruppen
*(Priorität: P0 | Findings: F-03)*

- **Spec vor Code?:** Ja – zuerst `docs/protocol.md` (Abschnitt 8.1/8.3) um den retrybaren 404-Fall bei `active` mit `lastSyncedSeq === 0` ergänzen.
- **Betroffene Dateien:**
  - Produktion: `web/src/sync/engine.ts` (`runSingleSyncCycle`)
  - Doku: `docs/protocol.md` (§8.1, §8.3)
  - Tests: `web/src/sync/sync.test.ts`, `web/e2e/link-transfer.spec.ts`
  - Nicht geändert: `web/src/storage/linkTransfer.ts` (Import bleibt `active` mit `lastSyncedSeq: 0`), `web/src/screens/HomeScreen.tsx` (ruft weiterhin `syncStoredGroups` auf)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `web_core`, `e2e`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `web/src/sync/sync.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-03 (F-03): Importierte Gruppenlinks werden als `active` gespeichert; ist die Gruppe auf dem Erstgerät noch `local_pending`, markiert der erste 404-Sync sie fälschlich dauerhaft als `expired`. Behandle in `runSingleSyncCycle` einen 404 bei `status === 'active'` und `lastSyncedSeq === 0` als retrybar und lasse den Status `active`; der Import bleibt bewusst `active` mit `lastSyncedSeq: 0`, weil der Importer kein `group.init` besitzt. Aktualisiere zuerst `docs/protocol.md` §8.1/§8.3 und ergänze Tests in `sync.test.ts` und `link-transfer.spec.ts`. Nicht Teil des Pakets: Änderungen an `linkTransfer.ts`, am Exportformat oder eine neue UI-Meldung für den retrybaren Fall.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make test-e2e`, `make build`. Neue Tests: `sync.test.ts` → „treats 404 on active group with lastSyncedSeq 0 as retryable“; `link-transfer.spec.ts` → „imported pending group becomes active after creator syncs“.

#### WP-04: Fokus-Trap/Escape im Bestätigungsdialog und Fokusführung der Gruppen-Tabs
*(Priorität: P1 | Findings: F-04, F-12)*

- **Spec vor Code?:** Ja – zuerst `docs/ui.md` (Abschnitt 6.5) um das ARIA-Tabs-Tastaturmuster ergänzen.
- **Betroffene Dateien:**
  - Produktion: `web/src/components/ConfirmRemoveGroupDialog.tsx`, `web/src/components/GroupSettingsSheet.tsx`, `web/src/components/BottomSheet.tsx`, `web/src/screens/GroupScreen.tsx` (`handleTabKeyDown`)
  - Doku: `docs/ui.md` (§6.5)
  - Tests: `web/e2e/accessibility.spec.ts` (neu)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `spec_ui`, `web_ui_shared`, `web_ui_focus`, `e2e`
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="web/src/components/ConfirmRemoveGroupDialog.tsx,web/src/components/GroupSettingsSheet.tsx,web/src/screens/GroupScreen.tsx"`
  - Manuell im Chat: keine (neue E2E-Datei; bestehende Muster über `e2e`-Profil)
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-04 (F-04, F-12): Der Bestätigungsdialog „Gruppe entfernen“ hat keine Fokus-Trap und Escape schließt Dialog plus Settings-Sheet; außerdem bewegt die Tab-Tastaturnavigation den Fokus nicht mit. Implementiere Fokus-Trap/Escape-Isolation im Dialog mit Fokus-Restoration und ein Roving-`tabIndex`/Fokusführung für die Gruppen-Tabs. Ergänze zuerst das ARIA-Tabs-Muster in `docs/ui.md` §6.5 und sichere beides in `web/e2e/accessibility.spec.ts`. Nicht Teil des Pakets: Touch-Targets oder Safe-Area-Anpassungen.
- **Verifikation (Definition of Done):** `make lint`, `make test-e2e`, `make build`. Neue Tests: `accessibility.spec.ts` → „Escape closes only the confirm dialog and restores focus“, „Arrow keys move focus between group tabs“.

#### WP-05: 44-px-Touch-Targets und Safe-Area-Padding des Sticky-Headers
*(Priorität: P1 | Findings: F-05, F-06)*

- **Spec vor Code?:** Nein – `docs/ui.md` §6.5 (44×44 px, Safe-Areas) ist bereits verbindlich.
- **Betroffene Dateien:**
  - Produktion: `web/src/screens/HomeScreen.tsx` (Footer-Links), `web/src/screens/GroupScreen.tsx` (`headerSubtitle`-Sync-Status-Button), `web/src/components/AppShell.tsx` (Sticky-Header/Safe-Area)
  - Doku: keine
  - Tests: `web/e2e/accessibility.spec.ts` (erweitern), `web/e2e/pwa.spec.ts` (erweitern)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `spec_ui`, `web_ui_shared`, `web_ui_focus`, `e2e`
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="web/src/screens/HomeScreen.tsx,web/src/screens/GroupScreen.tsx"`
  - Manuell im Chat: keine
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-05 (F-05, F-06): Footer-Links und der Sync-Status-Button unterschreiten 44 px, und der Sticky-Header verliert bei sichtbarem Announcement-Banner das Safe-Area-Top-Padding. Setze `min-h-11`/`min-w-11` auf die betroffenen interaktiven Elemente und halte `pt-safe` unabhängig vom Banner am Sticky-Header. Ergänze Bounding-Box-Checks in `web/e2e/accessibility.spec.ts` und einen Header-Check in `web/e2e/pwa.spec.ts`. Nicht Teil des Pakets: Änderungen an der Banner-Logik oder am Layout der Sheets.
- **Verifikation (Definition of Done):** `make lint`, `make test-e2e`, `make build`. Neue Tests: `accessibility.spec.ts` → „footer links and sync status meet 44px touch target“; `pwa.spec.ts` → „sticky header keeps safe-area padding with announcement banner“.

#### WP-06: IdentityModal bei parallel gelöschtem Teilnehmer nicht blockieren
*(Priorität: P1 | Findings: F-07)*

- **Spec vor Code?:** Nein – `docs/ui.md` §4.2/§6.6 beschreibt den Fallback bereits.
- **Betroffene Dateien:**
  - Produktion: `web/src/components/IdentityModal.tsx` (`handleSelectExisting`), `web/src/screens/GroupScreen.tsx` (`handleSelectSelfParticipant`)
  - Doku: keine
  - Tests: `web/e2e/identity-modal.spec.ts` (neu)
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `spec_ui`, `web_ui_shared`, `web_ui_focus`, `e2e`
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="web/src/components/IdentityModal.tsx,web/src/screens/GroupScreen.tsx"`
  - Manuell im Chat: keine
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-06 (F-07): Wird ein im „Wer bist du?“-Dialog gewählter Teilnehmer parallel gelöscht, bleibt `submitting=true` hängen und alle Controls inklusive „Zurück zur Übersicht“ sind deaktiviert. Setze `submitting` im `finally` zurück, prüfe die Teilnehmer-Existenz vor dem Setzen von `selfParticipantId` und erlaube Abbruch/Zurück jederzeit. Ergänze einen Playwright-Test in `web/e2e/identity-modal.spec.ts`, der das parallele Löschen über zwei Seiten simuliert. Nicht Teil des Pakets: Änderungen an der Identitätsauswahl-Logik für bestehende Teilnehmer.
- **Verifikation (Definition of Done):** `make lint`, `make test-e2e`, `make build`. Neuer Test: `identity-modal.spec.ts` → „deleted participant selection leaves modal usable“.

#### WP-07: `selfParticipantId` beim Öffnen einer Remote-Gruppe im Multi-Tab-Kontext erhalten
*(Priorität: P1 | Findings: F-08)*

- **Spec vor Code?:** Nein – `docs/protocol.md` §8.2 definiert `selfParticipantId` als lokale Metadaten; keine Vertragsänderung.
- **Betroffene Dateien:**
  - Produktion: `web/src/storage/db.ts` (`saveOpenedRemoteGroup`), `web/src/sync/engine.ts` (`openGroupFromSecret`)
  - Doku: keine
  - Tests: `web/src/storage/storage.test.ts`, `web/src/sync/sync.test.ts`
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: `meta`, `specs`, `web_core`
  - `web_ui_focus`: nicht benötigt
  - Manuell im Chat: `web/src/storage/storage.test.ts`, `web/src/sync/sync.test.ts`
- **Start-Briefing für den Umsetzungs-Chat:** Arbeitspaket WP-07 (F-08): `saveOpenedRemoteGroup` überschreibt mit einem bedingungslosen `put` eine bereits gesetzte `selfParticipantId` aus einem anderen Tab. Stelle auf ein transaktionales Read-Modify-Write um, das vorhandene lokale Metadaten erhält, und sichere `openGroupFromSecret` dagegen ab. Ergänze Unit-Tests in `web/src/storage/storage.test.ts` und `web/src/sync/sync.test.ts`. Nicht Teil des Pakets: Multi-Tab-E2E oder Änderungen an der IndexedDB-Schema-Version.
- **Verifikation (Definition of Done):** `make lint`, `make test-web`, `make build`. Neue Tests: `storage.test.ts` → „saveOpenedRemoteGroup preserves existing selfParticipantId“; `sync.test.ts` → „openGroupFromSecret does not clear selfParticipantId“.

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