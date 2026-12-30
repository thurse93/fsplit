* **Aktuelle Phase:** Abschluss v1
* **Aktive Notebook-Quellen:** `snapshots/meta.md`, `snapshots/spec_ui.md`, `snapshots/web_core_api.md`, `snapshots/web_ui_shared.md`, `snapshots/web_ui_focus.md`
* **Exakter nächster Schritt:** Offenen Punkt unter „Bugs & offene Punkte“ prüfen: Sync-Fehlerstatus nach den Umbauten validieren

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Status | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- | :--- |
| **WP-01** | ✅ Erledigt | Nein *(internes Refactoring, `docs/protocol.md` §3.2 unverändert)* | – | Zentrale Event-Registry in `web/src/domain/` einführen (`parseEntryDeleteData` ergänzen, Parser & Reducer-Handler zentral bündeln, `switch` in `reducer.ts` ablösen) |
| **WP-02** | ✅ Erledigt | Nein | WP-01 ✅ | `SyncEngine` (`createLocalGroup`, `enqueueGroupEvents`) fail-fast an die zentrale Event-Validierung anbinden und den `group.meta.update`-Sonderfall für `cachedName` zentralisieren |
| **WP-03** | ✅ Erledigt | Ja (`docs/protocol.md` §8.2) | WP-02 ✅ | Lokale Performance-Optimierungen & unverschlüsselter inkrementeller Projektionscache in `fsplit_db` v1 (`web_core`) |
| **WP-04** | ✅ Erledigt | Ja (`docs/architecture.md`, `docs/protocol.md`, `README.md`) | – | Konfigurierbares Server-Event-Limit (`FSPLIT_GROUP_MAX_EVENTS`), Read-Only-Durchsetzung (`409` / `limitReached`) & `/api/v1/meta`-Limits (`groupTtlDays`, `maxEventsPerGroup`) (`backend`) |
| **WP-05PRE** | ✅ Erledigt | Nein *(internes Refactoring, `docs/protocol.md` §8.1 unverändert)* | WP-03 ✅ | `runSingleSyncCycle` in klar geschnittene Phasen (Create/Pull/Push/Post-Pull) und eine reine Fehler-/Statusübergangs-Klassifikation zerlegen (`web_core`) |
| **WP-05** | ✅ Erledigt | Ja (`docs/protocol.md` §8.1) | WP-04 ✅, WP-05PRE ✅ | Client-Anbindung für Event-Limit & `/api/v1/meta`-Limits in `web_core` (finaler Pull, Outbox-Bereinigung bei Read-Only, `limitReached`-Erkennung) |
| **WP-06** | ✅ Erledigt | Ja (`docs/ui.md` §4.3, §5.1, §5.2) | WP-05 ✅ | Feed-Windowing im Ausgaben-Tab („Ältere Einträge anzeigen“) & generische Nur-Lesen-Texte in `en.ts`/`de.ts` inkl. E2E-Abdeckung (`web_ui`) |

---

#### WP-06: Feed-Windowing im Ausgaben-Tab & generischere Read-Only-Texte

* **Spec vor Code:** Ja – `docs/ui.md` (§4.3 Feed-Windowing, §5.1 & §5.2 generischere Read-Only-Texte für `expired`) zuerst anpassen.
* **Abhängig von:** WP-05
* **Ziel:** DOM-Ruckeln bei sehr großen Gruppen im Ausgaben-Tab verhindern und die bestehenden Read-Only-Hinweise so formulieren, dass sie sowohl TTL-Ablauf als auch ein erreichtes Event-Limit verständlich abdecken (ohne Vorwarn-Banner).
  * Das Windowing bleibt auf den Ausgaben-Feed beschränkt; die Gruppenübersicht wird bei der erwarteten Gruppenzahl unter 100 nicht erweitert.
* **Betroffene Dateien:**
  * `docs/ui.md` (§4.3, §5.1, §5.2)
  * `web/src/screens/GroupScreen.tsx`
  * `web/src/i18n/en.ts`, `web/src/i18n/de.ts`, `web/src/i18n/i18n.test.ts`
  * `web/e2e/feed-windowing.spec.ts`, `web/e2e/offline-lifecycle.spec.ts`
* **Umsetzung:**
  1. **Feed-Windowing (`GroupScreen.tsx`):** Im Tab *Ausgaben* initial höchstens `100` Einträge rendern. Gibt es weitere ältere Einträge, erscheint am Listenende ein barrierefreier Button („Ältere Einträge anzeigen“ / „Show older entries“, Touch-Ziel `>= 44 px`), der jeweils schrittweise um weitere `100` Einträge erweitert. Beim Gruppenwechsel wird das Fenster wieder zurückgesetzt; Gesamtausgaben und Salden berechnen sich weiterhin über alle Einträge.
  2. **Generischere Read-Only-Texte (`en.ts` & `de.ts` synchron):** Status-Badge, Info-Banner in der Gruppenansicht und Hinweis im Teilen-Sheet für `status === 'expired'` so anpassen, dass beide Ursachen (auf dem Server abgelaufen oder Event-Limit erreicht) klar und ruhig abgedeckt sind.
  3. **E2E-Prüfung:** Bestehende `expired`-Assertions an die aktualisierten Texte anpassen und die Windowing-Interaktion mit 100 bzw. 101 Einträgen prüfen.
* **Akzeptanzkriterien & Tests:**
  * Große Feeds rendern initial maximal 100 DOM-Einträge und blenden per Klick nachladbar alle weiteren Einträge in 100er-Schritten ein; kleine Gruppen (`<= 100` Einträge) zeigen keinen zusätzlichen Button.
  * Alle neuen/angepassten i18n-Keys sind in `en.ts` und `de.ts` synchron gepflegt.
  * `make lint`, `make test-web` und `make test-e2e` laufen fehlerfrei durch.

---

## Abschnitt B: Architektur- & Wartbarkeits-Notizen für Post-v1

3. **Gemeinsame Gruppen-Index-Abstraktion für Link-Transfer und Link-Vault**
   - **Betroffene Stellen:** `web/src/storage/linkTransfer.ts`, `web/src/storage/db.ts`, `web/src/crypto/link.ts`, `docs/protocol.md` §8.3, `docs/roadmap.md` Backlog „Verschlüsselter Link-Vault“.
   - **Warum es später wehtut:** Der Vault braucht dieselbe Secret-Validierung, Gruppenliste und Merge-Logik wie Import/Export; zwei getrennte Pfade würden `selfParticipantId` und Metadaten unterschiedlich behandeln.
   - **Sinnvoller Zeitpunkt/Hebel:** Vor dem Vault-Prototyp die Index-Operationen (list/merge/validate) aus `linkTransfer.ts` in ein eigenes Modul extrahieren.

---

## Bugs & offene Punkte

* [ ] Aktuell zeigt die UI als Status statt eines "Sync failed" o.ä. an. 1. Validieren, ob das so stimmt nach den ganzen umbauarbeiten? -> Falls ja, überlegen, ob sich so ein status lohnt

---

## Backlog (nach v1 – architektonisch offen gehalten)

* [ ] Vorwarn-UX (TTL & Event-Limit): Dezente Frühwarnung in der Gruppe vor Ablauf der Inaktivitäts-TTL bzw. ab ~85 % Auslastung von `meta.limits.maxEventsPerGroup`
* [ ] Erstaufruf-Performance für sehr große Gruppen (?): Erhöhte Pull-Seitengröße bzw. Lade-Fortschrittsanzeige in `openGroupFromSecret`, wenn ein neues Gerät erstmalig mehrere tausend Events vom Server nachzieht.
* [ ] Weiterführende clientseitige Auswertungen & Diagramme (z. B. Ausgaben pro Person, Zeitverlauf)
* [ ] Unterstützung mehrerer Zahler in der Benutzeroberfläche (im Datenmodell ab v1 vorbereitet)
* [ ] Weitere Sprachpakete (z. B. Französisch, Italienisch, Spanisch; optional RTL-Sprachen)
* [ ] Schneller 1-Tap-Zahlerwechsel im Ausgaben-Formular (z. B. Chips/Leiste mit „Du“ vorne für bequemes Erfassen fremder Belege)
* [ ] **Verschlüsselte Link-Vault mit Recovery-Code (Wipe-/Multi-Device-Recovery):** Optionaler, clientseitig verschlüsselter Gruppen-Index auf dem Server,
  der sich über einen einzelnen Recovery-Code (z. B. im Passwortmanager) vollständig auf einem neuen oder geleerten Gerät rehydrieren lässt.
  *(Passkeys/WebAuthn PRF vorerst bewusst zurückgestellt, um keine Account-/WebAuthn-Komplexität einzuführen.)*
  Auch als Alternative für den bestehenden Import-Export??