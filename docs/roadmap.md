* **Aktuelle Phase:** Abschlussarbeiten der vereinheitlichten Codebase
* **Exakter nächster Schritt:** WP-12 — Teststrategie und Abschlussstatus synchronisieren

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Status | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- | :--- |
| **WP-10** | ✅ Erledigt | Ja, falls neue Fehlertexte/-zustände nötig sind | – | Gerätewechsel-Import atomar machen und Storage-Fehler sichtbar behandeln |
| **WP-11** | ✅ Erledigt | Nein, bestehende Fehleranzeige um einen separaten Fehlzustand ergänzt | – | Geworfene Sync-/Storage-Fehler dürfen keinen falschen Status „Synchronisiert“ hinterlassen |
| **WP-12** | ⏳ Offen | Nein | WP-11 | Teststrategie und Abschlussstatus mit dem geprüften Gesamtstand synchronisieren |

---

### Arbeitspakete

Für alle Pakete gilt: Keine neuen Features oder UX-Änderungen außerhalb der beschriebenen Fehlerpfade. Abweichungen von bestehenden Verträgen zuerst in der betroffenen Spec dokumentieren. Am Paketende Status und exakten nächsten Schritt hier aktualisieren.

#### WP-10 — Gerätewechsel-Import atomar machen und Fehler sichtbar behandeln

**Ziel:** Verhindern, dass ein fehlgeschlagener Link-Import nur einen Teil der Gruppen speichert oder im UI als Datei-Lesefehler bzw. unbehandelte Promise-Rejection endet. Fehler beim Erstellen eines Exports sollen ebenfalls sichtbar rückgemeldet werden.

**Spec vor Code?** Für die atomare Persistenz und Fehlerbehandlung ist keine Protokolländerung nötig. Falls dafür neue sichtbare Fehlermeldungen oder Zustände eingeführt werden, zuerst `docs/ui.md` Abschnitt 3.3 aktualisieren; normale Import-/Export-Abläufe bleiben unverändert.

**Dateien:**
- **Ändern:** `web/src/storage/db.ts`, `web/src/storage/linkTransfer.ts`, `web/src/components/AppSettingsTransferSection.tsx`, `web/src/i18n/en.ts`, `web/src/i18n/de.ts`.
- **Tests:** `web/src/storage/storage.test.ts` und `web/e2e/link-transfer.spec.ts`; bestehende Import-/Export-Assertions erhalten.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den folgenden UI-Fokus setzen.

**Umsetzung:**
1. Importdaten weiterhin vollständig validieren und Schlüssel vor dem Schreiben ableiten; danach neue Gruppen in einer IndexedDB-Transaktion atomar einfügen. Bereits vorhandene und innerhalb derselben Datei doppelte Gruppen bleiben unverändert/übersprungen, und die bisherigen Zähler bleiben korrekt.
2. Schlägt die Transaktion fehl, darf keine Teilmenge des Imports dauerhaft übernommen werden. Storage-Fehler in der UI als Importfehler anzeigen, den Busy-Zustand zuverlässig zurücksetzen und nach Fehlern keinen Erfolg melden.
3. Fehler beim Lesen der Gruppenliste für Datei- oder Zwischenablage-Export ebenfalls in der bestehenden Feedbackfläche anzeigen, statt sie unbehandelt aus den Event-Handlern laufen zu lassen.
4. Keine Änderungen an Origin-Bindung, Importformat, Secret-Validierung, Importreihenfolge oder UX erfolgreicher Transfers.

**Positivbeispiele:** `web/src/storage/db.ts` verwendet bereits IndexedDB-Transaktionen für zusammengehörige Schreibvorgänge; `web/src/storage/linkTransfer.ts` kapselt Schema-/Origin-Validierung. `web/e2e/link-transfer.spec.ts` deckt den regulären Gerätewechselvertrag ab.

**Definition of Done:** Ein Fehler beim Schreiben einer beliebigen Gruppe hinterlässt keine teilweise importierte Gruppe-Menge; UI zeigt bei Import- und Export-Storagefehlern eine lokalisierte Rückmeldung in beiden v1-Sprachen. Duplikat-/Skip-Verhalten und erfolgreiche Transfers bleiben unverändert. Gezielte Tests sowie `make test-web`, `make test-e2e` und `make lint` bestehen.

#### WP-11 — Fehlerhafte Sync-Durchläufe im Gruppenstatus abbilden

**Ziel:** Verhindern, dass ein unerwartet geworfener Fehler beim Gruppenladen, Synchronisieren oder Neuladen den letzten Status „Synchronisiert“ stehen lässt. Der lokale Gruppenstand bleibt weiterhin sichtbar.

**Architekturentscheidung:** Die in WP-07 festgelegte Modulgrenze bleibt bestehen: `SyncEngine` bleibt Orchestrator; HTTP-Fehlerklassifikation bleibt in `syncTransitions.ts`. Dieses Paket ergänzt keine neue Engine-Aufteilung und keinen neuen Lifecycle-Zustand.

**Spec vor Code?** Nein, solange vorhandene Fehlerkommunikation eingehalten wird: Netzwerk- und Sync-Fehler werden gemäß `docs/ui.md` Abschnitten 5.1 und 6.6 weiterhin als Offline-/Fehlerzustand angezeigt. Falls eine separate Meldung oder ein neuer sichtbarer Zustand erforderlich erscheint, zuerst `docs/ui.md` anpassen.

**Dateien:**
- **Ändern:** `web/src/screens/GroupScreen.tsx` und bei Bedarf `web/src/screens/groupViewModel.ts`.
- **Tests:** `web/src/screens/groupViewModel.test.ts` sowie vorhandene Gruppen-E2E-Suiten; gezielte Tests für abgelehnte Sync- und Storage-Aufrufe ergänzen.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den nächsten Fokus prüfen.

**Umsetzung:**
1. Fehlerpfade für `storage.getGroup`, `engine.syncGroup` und `reloadFromStorage` einzeln erfassen; kein Fehler darf stillschweigend einen erfolgreichen Sync suggerieren.
2. Geworfene Sync-Fehler in den bestehenden Fehler-/Offline-Status überführen. Storage-Ladefehler dürfen ebenfalls nicht als „Synchronisiert“ erscheinen; dabei den letzten gültigen lokalen Stand beibehalten, soweit vorhanden.
3. Erwartete `SyncOutcome`-Werte unverändert behandeln: insbesondere `expired`, `conflict`, `offline_or_error` und erfolgreiches Sync-Verhalten.
4. Race-/Unmount-Schutz und Synchronisierung pro Gruppe nicht verändern; keine neue UX für reguläre Netzwerkfehler einführen.

**Positivbeispiele:** `web/src/sync/syncTransitions.ts` klassifiziert reguläre API-Fehler; `web/src/screens/groupViewModel.ts` bildet Lifecycle und letzten Sync-Ausgang auf einen UI-Status ab. Die bestehende Entscheidung aus WP-07 in `docs/roadmap.md` und der Modulvertrag in `docs/protocol.md` Abschnitt 8.1 bleiben maßgeblich.

**Definition of Done:** Bei jedem simulierten geworfenen Lade-/Sync-Fehler zeigt die UI keinen falschen Erfolgsstatus; bei verfügbaren lokalen Daten bleiben diese sichtbar. Reguläre Statusübergänge und Sync-Serialisierung bleiben unverändert. Gezielte Regressionstests sowie `make test-web`, `make test-e2e` und `make lint` bestehen.

#### WP-12 — Teststrategie und Abschlussdokumentation synchronisieren

**Ziel:** Die Teststrategie und Roadmap an den tatsächlich geprüften Gesamtstand anpassen und die vereinheitlichte Codebase nachvollziehbar abschließen.

**Spec vor Code?** Nein. Es handelt sich um Dokumentationspflege ohne Vertrags- oder Verhaltensänderung.

**Dateien:**
- **Ändern:** `docs/protocol.md` Abschnitt 1.3 und `docs/roadmap.md`.

**Umsetzung:**
1. Die Beschreibung der Chromium-E2E-Suite in `docs/protocol.md` an den aktuellen Umfang und die vorhandene fachliche Aufteilung anpassen; keine starre Testzahl festschreiben, wenn sie nicht als verbindlicher Grenzwert gemeint ist.
2. Nach WP-10 und WP-11 deren Status und Ergebnisse in der Übersicht festhalten, abgeschlossene Pakete aus der aktiven Liste entfernen und den nächsten Schritt eindeutig benennen.
3. Die Abschlusschecks mit den Makefile-Targets dokumentieren. Offene Post-v1-Themen bleiben im Backlog und werden nicht als v1-Abschlussblocker umetikettiert.

**Definition of Done:** `docs/protocol.md` beschreibt die vorhandene Teststrategie ohne widersprüchliche Größenangabe; `docs/roadmap.md` enthält nur aktive Abschlussarbeiten in Abschnitt A, den korrekten nächsten Schritt und weiterhin den unveränderten Post-v1-Backlog. `make test`, `make lint` und `make test-go-postgres` sind erfolgreich.

---

## Abschnitt B: Architektur- & Wartbarkeits-Notizen für Post-v1

1. **Gemeinsame Gruppen-Index-Abstraktion für Link-Transfer und Link-Vault**
   - **Betroffene Stellen:** `web/src/storage/linkTransfer.ts`, `web/src/storage/db.ts`, `web/src/crypto/link.ts`, `docs/protocol.md` §8.3, `docs/roadmap.md` Backlog „Verschlüsselter Link-Vault“.
   - **Warum es später wehtut:** Der Vault braucht dieselbe Secret-Validierung, Gruppenliste und Merge-Logik wie Import/Export; zwei getrennte Pfade würden `selfParticipantId` und Metadaten unterschiedlich behandeln.
   - **Sinnvoller Zeitpunkt/Hebel:** Vor dem Vault-Prototyp die Index-Operationen (list/merge/validate) aus `linkTransfer.ts` in ein eigenes Modul extrahieren.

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
