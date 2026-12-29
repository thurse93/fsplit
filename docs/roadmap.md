* **Aktuelle Phase:** Abschluss v1
* **Aktive Notebook-Quellen:** <Pause zum Füllen von Abschnitt A>
* **Exakter nächster Schritt:** <Pause zum Füllen von Abschnitt A>

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- |
| **WP-01** | Nein *(internes Refactoring, `docs/protocol.md` §3.2 unverändert)* | – | Zentrale Event-Registry in `web/src/domain/` einführen (`parseEntryDeleteData` ergänzen, Parser & Reducer-Handler zentral bündeln, `switch` in `reducer.ts` ablösen) |
| **WP-02** | Nein | WP-01 | `SyncEngine` (`createLocalGroup`, `enqueueGroupEvents`) fail-fast an die zentrale Event-Validierung anbinden und den `group.meta.update`-Sonderfall für `cachedName` zentralisieren |
| **WP-03** | Ja (`docs/protocol.md` §8.2) | WP-02 | Lokale Performance-Optimierungen & unverschlüsselter inkrementeller Projektionscache in `fsplit_db` v1 (`web_core`) |
| **WP-04** | Ja (`docs/architecture.md`, `docs/protocol.md`) | – | Konfigurierbares Server-Event-Limit (`FSPLIT_MAX_EVENTS_PER_GROUP`), Read-Only-Durchsetzung (`409` / `limitReached`) & `/api/v1/meta`-Limits (`groupTtlDays`, `maxEventsPerGroup`) (`backend`) |
| **WP-05** | Ja (`docs/protocol.md` §8.1) | WP-03, WP-04 | Client-Anbindung für Event-Limit & `/api/v1/meta`-Limits in `web_core` (finaler Pull, Outbox-Bereinigung bei Read-Only, `limitReached`-Erkennung) |
| **WP-06** | Ja (`docs/ui.md` §4.3, §5.1, §5.2) | WP-05 | Feed-Windowing im Ausgaben-Tab („Ältere Einträge anzeigen“) & generischere Read-Only-Texte in `en.ts`/`de.ts` inkl. E2E-Abdeckung (`web_ui`) |


---

#### WP-01: Zentrale Event-Registry im Domänenkern

* **Spec vor Code:** Nein *(Protokoll und Event-Format aus `docs/protocol.md` §3.2 bleiben unverändert)*
* **Abhängig von:** –
* **Ziel:** Alle v1-Eventtypen (`group.init`, `group.meta.update`, `participant.upsert`, `participant.delete`, `entry.upsert`, `entry.delete`) an einer einzigen Stelle in `web/src/domain/` registrieren, sodass Typen, Validierung und Projektions-Handler nicht mehr auseinanderdriften.
* **Betroffene Dateien:**
  * `web/src/domain/types.ts`
  * `web/src/domain/validation.ts`
  * `web/src/domain/reducer.ts`
  * `web/src/domain/index.ts`
  * *(optional neu)* `web/src/domain/eventRegistry.ts`
  * Domain-Unit-Tests in `web/src/domain/`
* **Umsetzung:**
  1. `parseEntryDeleteData` in `web/src/domain/validation.ts` ergänzen (analog zu `parseParticipantDeleteData`) und die Inline-Prüfung aus `reducer.ts` entfernen.
  2. Schlanke, abhängigkeitsfreie, typisierte Event-Registry einführen, die pro `DomainEventPayload['type']` Parser und Reducer-Handler bündelt und Vollständigkeit gegen `DomainEventPayload` zur Compile-Zeit erzwingt.
  3. Zentralen Einstiegspunkt `parseDomainEventPayload(raw: unknown): DomainEventPayload | null` aus `web/src/domain/index.ts` exportieren.
  4. Den manuellen `switch (eventType)` in `projectGroupState` (`reducer.ts`) durch den Registry-Lookup ersetzen; unbekannte Eventtypen und unbekannte Zusatzfelder werden weiterhin still ignoriert (Forward-Compatibility).
* **Akzeptanzkriterien & Tests:**
  * Alle bestehenden Reducer-, LWW-, Konflikt- und Forward-Compatibility-Tests bleiben ohne Anpassung der Fachlogik grün.
  * Neue Unit-Tests decken `parseEntryDeleteData` und `parseDomainEventPayload` ab (gültige Payloads, ungültige Felder, unbekannter `type`, Zusatzfelder).
  * Ein fehlender Registry-Eintrag für einen Eventtyp aus `DomainEventPayload` wird von `tsc --noEmit` als Compile-Fehler gemeldet.

#### WP-02: Schreibpfad der `SyncEngine` an die Event-Registry anbinden

* **Spec vor Code:** Nein
* **Abhängig von:** WP-01
* **Ziel:** Verhindern, dass fehlerhafte Payloads verschlüsselt in die Outbox gelangen, und Event-spezifische Metadaten-Logik aus `SyncEngine` herauslösen.
* **Betroffene Dateien:**
  * `web/src/sync/engine.ts`
  * `web/src/sync/sync.test.ts`
  * *(optional kleiner Metadaten-Helper in `web/src/domain/`)*
* **Umsetzung:**
  1. In `SyncEngine.enqueueGroupEvents` jedes übergebene `DomainEventPayload` vor `encryptEvent` über die zentrale Event-Validierung aus WP-01 prüfen und normalisieren (*fail-fast* mit klarem Fehler, bevor eine IndexedDB-Transaktion geöffnet wird).
  2. `SyncEngine.createLocalGroup` konsistent über dieselbe zentrale Event-Validierung führen, statt Einzelparser parallel zu verdrahten.
  3. Die Sonderabfrage `payload.type === 'group.meta.update'` für das `cachedName`-Update aus `enqueueGroupEvents` in einen zentralen Helper (z. B. `extractGroupMetadataPatch(payload)`) auslagern.
* **Akzeptanzkriterien & Tests:**
  * `enqueueGroupEvents` weist ungültige Payloads vor dem Verschlüsseln ab, ohne Einträge in `outbox` anzulegen oder `cachedName` zu verändern.
  * Normalisierte Werte (z. B. getrimmter Gruppenname) werden identisch im verschlüsselten Payload und im lokalen `cachedName`-Patch gespeichert.
  * Alle bestehenden Tests in `web/src/sync/sync.test.ts` sowie neue Tests für Fail-Fast-Validierung und `cachedName`-Patch laufen grün (`npx tsc --noEmit`, ESLint und Vitest ohne Fehler).

#### WP-03: Lokale Performance-Optimierungen & inkrementeller Projektionscache (`web_core`)

* **Spec vor Code:** Ja – `docs/protocol.md` §8.2 um den unverschlüsselten Object-Store `projections` in `fsplit_db` Version 1 ergänzen.
* **Abhängig von:** WP-02 *(nutzt Event-Registry aus WP-01 und `extractGroupMetadataPatch` aus WP-02)*
* **Ziel:** Kaltstarts und laufende Interaktionen in Gruppen mit mehreren tausend Events verzögerungsfrei halten, indem wiederholte Voll-Entschlüsselungen und Vollscans eliminiert werden.
* **Betroffene Dateien:**
  * `docs/protocol.md` (§8.2)
  * `web/src/domain/types.ts`, `web/src/domain/reducer.ts`, `web/src/domain/index.ts`
  * `web/src/storage/types.ts`, `web/src/storage/db.ts`, `web/src/storage/index.ts`
  * `web/src/sync/engine.ts`
  * Unit-Tests in `web/src/domain/domain.test.ts`, `web/src/storage/storage.test.ts`, `web/src/sync/sync.test.ts`
* **Umsetzung:**
  1. **Inkrementeller Reducer (`web/src/domain/`):** Serialisierbare Basisprojektion (`GroupProjectionSnapshot` mit `projectionVersion`, `projectedSeq`, `nextOrderIndex`, Gruppen-Stammdaten, `participants`, `entries`) und reine Funktionen für das inkrementelle Anwenden bestätigter Delta-Events sowie das Aufsetzen unbestätigter Outbox-Events (inkl. Salden-/Settlement-Berechnung) einführen. `projectGroupState(confirmed, pending)` bleibt als kompatible Fassade erhalten.
  2. **IndexedDB-Store `projections` & Bulk-Writes (`web/src/storage/`):**
     * Unverschlüsselten Store `projections` (Key: `groupId`) in `fsplit_db` Version 1 ergänzen (`getProjection`, `putProjection`, `deleteProjection`).
     * Range-Abfrage `listConfirmedEventsAfter(groupId, afterSeq)` ergänzen.
     * `deleteGroup` löscht den Eintrag in `projections` atomar mit.
     * In `saveOpenedRemoteGroup` und `applyPulledEvents` die `eventsStore.put`-Aufrufe innerhalb der Transaktion parallel anstoßen (`Promise.all` + `await tx.done`); `saveOpenedRemoteGroup` nimmt optional direkt den initialen Snapshot entgegen.
  3. **SyncEngine-Optimierungen (`web/src/sync/engine.ts`):**
     * `decryptConfirmed` und `openGroupFromSecret` in geordneten Chunks (z. B. 64 Events per `Promise.all`) statt streng sequentiell entschlüsseln.
     * `loadGroupState` nutzt einen In-Memory-Cache für die letzte bestätigte Basisprojektion + den IndexedDB-Snapshot in `projections` und lädt/entschlüsselt nur Events mit `seq > projectedSeq` sowie die Outbox. Bei fehlendem Snapshot, `projectionVersion`-Mismatch oder Inkonsistenz (`projectedSeq > group.lastSyncedSeq`) erfolgt automatisch ein vollständiger Neuaufbau aus `events`. Outbox-Events landen **niemals** im persistierten Snapshot.
     * `refreshCachedGroupMeta` vom Vollscan über `loadGroupState` entkoppeln: beim Pull ohnehin entschlüsselte Payloads direkt mit dem Metadaten-Helper aus WP-02 auswerten (bzw. bei Bedarf aus dem inkrementellen Projektionsstand aktualisieren).
* **Akzeptanzkriterien & Tests:**
  * Inkrementelle Projektion (Snapshot + Delta + Outbox) liefert in Tests für alle Eventtypen, LWW-Konflikte, Teilnehmer-Löschkonflikte und `unsupported_version`-Lücken exakt denselben `GroupState` wie ein Vollscan über `projectGroupState`.
  * `projectionVersion`-Mismatch löst einen transparenten Neuaufbau aus dem unveränderten `events`-Store aus.
  * Eigene Outbox-Schreibvorgänge verändern den gespeicherten `projections`-Snapshot nicht; `deleteGroup` entfernt ihn vollständig.
  * Ein Sync mit neuen Remote-Events entschlüsselt die bereits bestätigten Alt-Events nicht erneut.
  * `make lint` und `make test-web` laufen fehlerfrei durch.

#### WP-04: Konfigurierbares Event-Limit pro Gruppe & `/api/v1/meta`-Limits (`backend`)

* **Spec vor Code:** Ja – `docs/architecture.md` (§4, §7), `docs/protocol.md` (§5, §6.3, §7, §9) und `README.md` zuerst anpassen.
* **Abhängig von:** –
* **Ziel:** Technische Lücke eines unbegrenzten Event-Wachstums pro Gruppe serverseitig schließen (Read-Only statt Datenverlust durch Löschen) und Instanz-Limits zentral über `GET /api/v1/meta` bereitstellen.
* **Betroffene Dateien:**
  * `docs/architecture.md`, `docs/protocol.md`, `README.md`
  * `internal/config/config.go`, `internal/config/config_test.go`
  * `internal/store/store.go`, `internal/store/sqlite.go`, `internal/store/postgres.go`, `internal/store/contract_test.go`
  * `internal/server/groups.go`, `internal/server/meta.go`, `internal/server/server.go`, `cmd/fsplit/main.go`
  * Zugehörige Go-Tests (`internal/server/groups_test.go`, `internal/server/meta_test.go`, `cmd/fsplit/main_test.go`)
* **Umsetzung:**
  1. **Konfiguration:** Neue Umgebungsvariable `FSPLIT_MAX_EVENTS_PER_GROUP` (Default `5000`, `0` = unbegrenzt; negative oder nicht-ganzzahlige Werte führen zum Fail-Fast-Startfehler, analog zu `FSPLIT_GROUP_TTL_DAYS`). Nicht-sensitiven Konfigurationswert beim Server-Start auf `INFO` mitloggen.
  2. **Store-Durchsetzung (SQLite & PostgreSQL):**
     * Neuen Sentinel-Fehler `ErrGroupEventLimitReached` in `internal/store/store.go` definieren.
     * In `CreateGroup` und `AppendEvents` innerhalb der Schreib-Transaktion prüfen, ob `maxEventsPerGroup > 0` und `currentLastSeq + len(newEvents) > maxEventsPerGroup` (nach Deduplizierung bereits vorhandener `eventId`s). Bei Überschreitung atomar abbrechen (keine Teil-Annahme). Bereits vollständig vorhandene Batches (`len(newEvents) == 0`) bleiben auch bei erreichtem Limit idempotent erfolgreich.
     * `ListEvents` liefert zusätzlich `LimitReached bool` (`maxEventsPerGroup > 0 && lastSeq >= maxEventsPerGroup`); Lesezugriffe bleiben bei erreichtem Limit unbegrenzt möglich, bis der bestehende TTL-Cleanup greift.
  3. **HTTP-API:**
     * `POST /api/v1/groups` und `POST /api/v1/groups/{groupId}/events` mappen `ErrGroupEventLimitReached` auf `409 Conflict` mit `error.code = "group_event_limit_reached"` (fällt automatisch unter das bestehende `WARN`-Logging für `409`).
     * `GET /api/v1/groups/{groupId}/events` ergänzt `"limitReached": true|false` im JSON-Response.
     * `GET /api/v1/meta` ergänzt das Objekt `"limits": { "groupTtlDays": <int|null>, "maxEventsPerGroup": <int|null> }` (Server-Konfiguration `0` wird als `null` serialisiert).
* **Akzeptanzkriterien & Tests:**
  * Config-Tests decken Default (`5000`), `0` (unbegrenzt), gültige positive Werte sowie negative/ungültige Werte ab.
  * Store-Contract-Tests (SQLite + optional PostgreSQL) prüfen: Schreiben bis exakt `maxEvents`, atomare Ablehnung bei Überschreitung (einzelnes Event & Batch), idempotenter Retry bereits gespeicherter Events bei voller Gruppe, unveränderte Lesbarkeit inkl. `LimitReached == true`, sowie deaktiviertes Limit bei `0`.
  * API-Tests prüfen `409 group_event_limit_reached`, `limitReached` in `GET .../events` und `limits` in `GET /api/v1/meta` (inkl. `null`-Serialisierung bei `0`).
  * `make lint` und `make test-go` laufen fehlerfrei durch.

#### WP-05: Client-Anbindung für Event-Limit, Outbox-Bereinigung & `/api/v1/meta`-Limits (`web_core`)

* **Spec vor Code:** Ja – `docs/protocol.md` §8.1 (Übergang in Read-Only bei `group_event_limit_reached` / `limitReached` und Outbox-Bereinigung bei `expired`) präzisieren.
* **Abhängig von:** WP-03, WP-04
* **Ziel:** Den Client sauber auf serverseitig volle Gruppen und das neue `/api/v1/meta`-Schema einstellen, ohne Endlos-Retries oder lokal divergierende Outbox-Salden.
* **Betroffene Dateien:**
  * `docs/protocol.md` (§8.1)
  * `web/src/storage/db.ts`, `web/src/storage/storage.test.ts`
  * `web/src/sync/apiClient.ts`, `web/src/sync/engine.ts`, `web/src/sync/index.ts`, `web/src/sync/sync.test.ts`
* **Umsetzung:**
  1. **API-Client (`web/src/sync/apiClient.ts`):**
     * `ApiError` um den Getter `isEventLimitReached` (`status === 409 && code === 'group_event_limit_reached'`) ergänzen.
     * `ListEventsApiResponse` um optionales `limitReached?: boolean` ergänzen.
     * `MetaApiResponse` und `FetchApiClient.fetchMeta()` um `limits?: { groupTtlDays: number | null; maxEventsPerGroup: number | null }` (defensiv geparst) ergänzen und im `InstanceMetaResult` von `SyncEngine.fetchInstanceMeta()` durchreichen.
  2. **Atomares Read-Only + Outbox-Aufräumen (`web/src/storage/db.ts`):**
     * Methode (z. B. `markGroupExpiredAndClearOutbox(groupId)`) ergänzen, die in einer Transaktion `status = 'expired'` setzt und alle verbliebenen `outbox`-Einträge der Gruppe löscht (inkl. In-Memory-Cache-Konsistenz in `SyncEngine`).
  3. **Sync-Lifecycle (`web/src/sync/engine.ts`):**
     * **Pull & Erstaufruf:** Meldet `GET .../events` nach dem letzten Page-Pull `limitReached === true`, setzt `openGroupFromSecret` die neu geöffnete Gruppe direkt mit `status: 'expired'` ab, und `runSingleSyncCycle` stellt aktive Gruppen nach Persistieren aller bestätigten Events atomar auf `status: 'expired'` um (inkl. Leeren verbleibender Outbox-Events) – ohne anschließenden Push-Versuch.
     * **Push-Ablehnung (`active`):** Liefert `POST .../events` `isEventLimitReached`, führt `SyncEngine` einen Best-Effort-Abschluss-Pull aus (für den vollständigen bestätigten Endstand), leert danach atomar die abgelehnte Outbox, setzt `status: 'expired'` und liefert `{ status: 'expired', groupStatus: 'expired' }`.
     * **Bestehender `404`-Pfad (`active`, `lastSyncedSeq > 0`):** Nutzt ebenfalls die atomare Outbox-Bereinigung beim Übergang auf `expired`, damit auch bei TTL-Ablauf keine ungesendeten Offline-Einträge dauerhaft die lokalen Salden verfälschen.
     * **Schutz bei `local_pending`:** Trifft `POST /api/v1/groups` auf `isEventLimitReached`, bleibt die Gruppe unverändert lokal erhalten (kein Datenverlust durch Outbox-Löschung; Rückgabe als Fehler/Konflikt).
* **Akzeptanzkriterien & Tests:**
  * Unit-Tests decken alle Übergänge ab: `409 group_event_limit_reached` beim Push (inkl. finalem Pull + Outbox-Leerung + identischem Endstand ohne Phantom-Einträge), `limitReached: true` im regulären Pull und in `openGroupFromSecret`, `404`→`expired` mit Outbox-Leerung, `local_pending`-Schutz sowie Parsing von `meta.limits` (Zahlen, `null`, fehlend/ungültig).
  * `make lint` und `make test-web` laufen fehlerfrei durch.

#### WP-06: Feed-Windowing im Ausgaben-Tab & generischere Read-Only-Texte (`web_ui` + `e2e`)

* **Spec vor Code:** Ja – `docs/ui.md` (§4.3 Feed-Windowing, §5.1 & §5.2 generischere Read-Only-Texte für `expired`) zuerst anpassen.
* **Abhängig von:** WP-05
* **Ziel:** DOM-Ruckeln bei sehr großen Gruppen im Ausgaben-Tab verhindern und die bestehenden Read-Only-Hinweise so formulieren, dass sie sowohl TTL-Ablauf als auch ein erreichtes Event-Limit verständlich abdecken (ohne Vorwarn-Banner).
* **Betroffene Dateien:**
  * `docs/ui.md` (§4.3, §5.1, §5.2)
  * `web/src/screens/GroupScreen.tsx`, `web/src/screens/groupViewModel.tsx` (und zugehöriger Unit-Test)
  * `web/src/i18n/en.ts`, `web/src/i18n/de.ts`, `web/src/i18n/i18n.test.ts`
  * Betroffene E2E-Tests in `web/e2e/` (z. B. `offline-lifecycle.spec.ts` / `resilience.spec.ts`)
* **Umsetzung:**
  1. **Feed-Windowing (`GroupScreen.tsx`):** Im Tab *Ausgaben* initial höchstens z. B. `100` Einträge rendern. Gibt es weitere ältere Einträge, erscheint am Listenende ein barrierefreier Button („Ältere Einträge anzeigen“ / „Show older entries“, Touch-Ziel `>= 44 px`), der jeweils schrittweise um weitere `100` Einträge erweitert. Beim Gruppenwechsel wird das Fenster wieder zurückgesetzt; Gesamtausgaben und Salden berechnen sich weiterhin über alle Einträge.
  2. **Generischere Read-Only-Texte (`en.ts` & `de.ts` synchron):** Status-Badge, Info-Banner in der Gruppenansicht und Hinweis im Teilen-Sheet für `status === 'expired'` so anpassen, dass beide Ursachen (auf dem Server abgelaufen oder Event-Limit erreicht) klar und ruhig abgedeckt sind.
  3. **E2E-Prüfung:** Bestehende `expired`-Assertions an die aktualisierten Texte anpassen und mindestens einen E2E-Test für den Read-Only-Übergang bei erreichtem Event-Limit (oder die Windowing-Interaktion) ergänzen.
* **Akzeptanzkriterien & Tests:**
  * Große Feeds rendern initial maximal 100 DOM-Einträge und blenden per Klick nachladbar alle weiteren Einträge ein; kleine Gruppen (`<= 100` Einträge) zeigen keinen zusätzlichen Button.
  * Alle neuen/angepassten i18n-Keys sind in `en.ts` und `de.ts` synchron gepflegt.
  * `make lint`, `make test-web` und `make test-e2e` laufen fehlerfrei durch.

---

## Abschnitt B: Architektur- & Wartbarkeits-Notizen für Post-v1


1. **i18n-Namespaces und Key-Parität für weitere Sprachen/RTL**
   - **Betroffene Stellen:** `web/src/i18n/en.ts`, `web/src/i18n/de.ts`, `web/src/i18n/core.ts`, `web/src/components/*`, `web/src/screens/*`.
   - **Warum es später wehtut:** Flache Keys ohne automatisierten Paritäts-/Plural-Test lassen Key-Drift und fehlende RTL-Texte erst beim Sprachpaket auffallen.
   - **Sinnvoller Zeitpunkt/Hebel:** Beim ersten zusätzlichen Sprachpaket Namespaces, Key-Paritätstest und RTL-Lint-Guard einführen.

3. **Gemeinsame Gruppen-Index-Abstraktion für Link-Transfer und Link-Vault**
   - **Betroffene Stellen:** `web/src/storage/linkTransfer.ts`, `web/src/storage/db.ts`, `web/src/crypto/link.ts`, `docs/protocol.md` §8.3, `docs/roadmap.md` Backlog „Verschlüsselter Link-Vault“.
   - **Warum es später wehtut:** Der Vault braucht dieselbe Secret-Validierung, Gruppenliste und Merge-Logik wie Import/Export; zwei getrennte Pfade würden `selfParticipantId` und Metadaten unterschiedlich behandeln.
   - **Sinnvoller Zeitpunkt/Hebel:** Vor dem Vault-Prototyp die Index-Operationen (list/merge/validate) aus `linkTransfer.ts` in ein eigenes Modul extrahieren.

4. **Sync-Engine in testbare Phasen zerlegen**
   - **Betroffene Stellen:** `web/src/sync/engine.ts` (`runSingleSyncCycle`), `web/src/sync/apiClient.ts`, `web/src/storage/db.ts`.
   - **Warum es später wehtut:** Pull, Push, Post-Pull, Statusübergänge und Fehlerklassifikation liegen in einem Pfad; Vault-Sync oder Hintergrund-Sync würden ihn weiter aufblähen und schwer isoliert testbar machen.
   - **Sinnvoller Zeitpunkt/Hebel:** Den Zyklus in kleine Phasen (pull/push/post-pull/status) zerlegen, bevor ein Vault- oder Hintergrund-Sync dazukommt.

---

## Bugs & offene Punkte

* [ ] Aktuell zeigt die UI als Status statt eines "Sync failed" o.ä. an. 1. Validieren, ob das so stimmt nach den ganzen umbauarbeiten? -> Falls ja, überlegen, ob sich so ein status lohnt

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Vorwarn-UX & Gruppen-Rollover (TTL & Event-Limit): Dezente Frühwarnung in der Gruppe vor Ablauf der Inaktivitäts-TTL bzw. ab ~85 % Auslastung von `meta.limits.maxEventsPerGroup`
* [ ] Erstaufruf-Performance für sehr große Gruppen (?): Erhöhte Pull-Seitengröße bzw. Lade-Fortschrittsanzeige in `openGroupFromSecret`, wenn ein neues Gerät erstmalig mehrere tausend Events vom Server nachzieht.
* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Schneller 1-Tap-Zahlerwechsel im Ausgaben-Formular (z. B. Chips/Leiste mit „Du“ vorne für bequemes Erfassen fremder Belege)
* [ ] **Verschlüsselte Link-Vault mit Recovery-Code (Wipe-/Multi-Device-Recovery):** Optionaler, clientseitig verschlüsselter Gruppen-Index auf dem Server,
  der sich über einen einzelnen Recovery-Code (z. B. im Passwortmanager) vollständig auf einem neuen oder geleerten Gerät rehydrieren lässt.
  *(Passkeys/WebAuthn PRF vorerst bewusst zurückgestellt, um keine Account-/WebAuthn-Komplexität einzuführen.)*
  Auch als Alternative für den bestehenden Import-Export??