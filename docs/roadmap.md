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

5. **Inkrementelle Domänenprojektion für Auswertungen und große Gruppen**
   - **Betroffene Stellen:** `web/src/domain/reducer.ts` (`projectGroupState`), `web/src/domain/balances.ts`, `web/src/storage/db.ts`, `docs/roadmap.md` Backlog „Weiterführende Auswertungen & Diagramme“.
   - **Warum es später wehtut:** Jede Ansicht projiziert alle Events neu; mit „kein fachliches Limit“ für Einträge und späteren Diagrammen wird der Vollscan zum Performance-Engpass.
   - **Sinnvoller Zeitpunkt/Hebel nach v1:** Vor den ersten Auswertungen einen inkrementellen Projektions-Cache oder materialisierten Gruppenstand in IndexedDB einführen.


---

## Bugs & offene Punkte

* [ ] Aktuell zeigt die UI als Status statt eines "Sync failed" o.ä. an. 1. Validieren, ob das so stimmt nach den ganzen umbauarbeiten? -> Falls ja, überlegen, ob sich so ein status lohnt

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