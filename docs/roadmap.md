* **Aktuelle Phase:** Vereinheitlichung der Codebase
* **Exakter nächster Schritt:** Abschluss-/Gesamtreview der vereinheitlichten Codebase (keine weiteren UI-Arbeitspakete offen)

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket | Status | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :--- | :--- | :--- | :--- | :--- |
| **WP-01** | ✅ Erledigt | Nein *(verhaltensneutrales Refactoring)* | – | Gemeinsame Formularhilfen und Datumsvalidierung konsolidieren |
| **WP-02** | ✅ Erledigt | Nein | – | Reines View-Model korrekt benennen und Smoke-Test prüfen |
| **WP-03** | ✅ Erledigt | Nein *(nur Testorganisation)* | – | Sync-Tests in fachliche Suiten zerlegen |
| **WP-04** | ✅ Erledigt | Nein *(nur Testorganisation)* | – | Domain-Tests in fachliche Suiten zerlegen |
| **WP-05** | ✅ Erledigt | Nein *(UX bleibt unverändert)* | – | `GroupScreen` entlang Feed und Salden aufteilen |
| **WP-06** | ✅ Erledigt | Nein *(UX bleibt unverändert)* | WP-01 | Split-UI aus `ExpenseSheet` extrahieren |
| **WP-07** | ✅ Erledigt | Nein *(bestehende Modulgrenze beibehalten)* | – | Verantwortung und Modulgrenze der `SyncEngine` entschieden |
| **WP-08** | ✅ Erledigt | Nein *(UX bleibt unverändert)* | – | Teilnehmerverwaltung aus `GroupSettingsSheet` extrahieren |
| **WP-09** | ✅ Erledigt | Nein *(UX bleibt unverändert)* | – | Transfer- und About-Bereiche aus `AppSettingsSheet` extrahieren |

---

### Arbeitspakete

Für alle Pakete gilt: Verhalten und UX bleiben erhalten, sofern das Paket nicht ausdrücklich eine Spec-Änderung vorsieht. Am Paketende Status und exakten nächsten Schritt hier aktualisieren. Bei UI-Paketen zusätzlich `UI_FOCUS_INCLUDE` in `scripts/snapshot.sh` auf das nächste UI-Arbeitspaket setzen (siehe `docs/ARBEITSWEISE.md`).

#### WP-01 — Gemeinsame Formularhilfen und Datumsvalidierung konsolidieren

**Ziel:** Doppelte Formularhilfen beseitigen und verhindern, dass die Settlement-Validierung von der Expense-Validierung abhängt. Die zwei `isValidIsoDate`-Implementierungen zusammenführen, indem Formulare die bereits vorhandene Domain-Validierung verwenden.

**Spec vor Code?** Nein. Das Paket ändert weder Datenformat noch Validierungsregeln. Falls beim Abgleich eine Verhaltensänderung nötig erscheint, zuerst `docs/architecture.md` bzw. `docs/ui.md` anpassen und diese aus dem Refactoring ausschließen.

**Dateien:**
- **Anlegen:** `web/src/components/formDate.ts`, `web/src/components/formFocus.ts`, `web/src/components/formDate.test.ts`.
- **Ändern:** `web/src/components/ExpenseSheet.tsx`, `SettlementSheet.tsx`, `expenseValidation.ts`, `settlementValidation.ts`, `expenseValidation.test.ts`, `settlementValidation.test.ts`.
- **Löschen/Verschieben:** keine.

**Umsetzung:**
1. `getTodayLocalIsoDate` aus `expenseValidation.ts` in `formDate.ts` verschieben; beide Formularvalidatoren importieren die neutrale Datumsfunktion von dort.
2. Die Duplikat-Implementierung `isValidIsoDate` aus `expenseValidation.ts` entfernen und die bestehende Funktion aus `web/src/domain` verwenden. Die fachliche Validierung bleibt damit an einer Stelle.
3. Die beiden identischen `focusAndScroll`-Funktionen in `formFocus.ts` zusammenführen und beide Sheets darauf umstellen. Unterschiedliche Session-Initialisierungen der beiden Sheets bleiben getrennt.
4. Datums- und Fokus-Verhalten in den bestehenden Unit-/E2E-Tests absichern; keine generische Form-Engine einführen.

**Positivbeispiele:** `web/src/domain/validation.ts` ist die bestehende zentrale Quelle für ISO-Datumsvalidierung. Die Validatoren neben ihren Formularen (`expenseValidation.ts` und `settlementValidation.ts`) bleiben das Muster für fachliche Draft-/Formlogik.

**Definition of Done:** Keine Datumsvalidierung ist mehr aus einer anderen Formulardomäne importiert; jeder gemeinsame Fokushelfer hat genau eine Implementierung; Tests decken lokales Datum und ungültige Kalendertage weiterhin ab. `make test-web` und `make lint` bestehen.

#### WP-02 — View-Model-Dateiendung und Smoke-Test bereinigen

**Ziel:** Reines TypeScript nicht als TSX ausweisen und den Smoke-Test auf seinen tatsächlichen Wert prüfen.

**Spec vor Code?** Nein. Keine fachliche oder UI-Verhaltensänderung.

**Dateien:**
- **Verschieben/Umbenennen:** `web/src/screens/groupViewModel.tsx` → `web/src/screens/groupViewModel.ts`.
- **Ändern:** `web/src/screens/groupViewModel.test.ts` nur dann, wenn der Import eine explizite Endung oder Anpassung benötigt; `web/src/smoke.test.ts` nur gemäß Entscheidung unten.
- **Löschen:** `web/src/smoke.test.ts`, falls kein konkretes Test-Setup-Verhalten abgesichert werden muss.

**Umsetzung:** Das View-Model umbenennen, alle Referenzen suchen und Build/Typecheck ausführen. Beim Smoke-Test entscheiden: Wenn er eine reale Vitest/WebCrypto-Voraussetzung prüft, diese explizit und ohne triviale `1 + 1`-Assertion testen; sonst den Test entfernen. Keine neuen Test-Runner-Abhängigkeiten hinzufügen.

**Positivbeispiele:** `web/src/screens/homeGroupStatus.ts` und die dazugehörige `homeGroupStatus.test.ts` verwenden `.ts` für reine Zustandslogik.

**Definition of Done:** Alle Importe lösen auf, die Dateiendung entspricht dem Inhalt und der Smoke-Test prüft entweder einen benannten, relevanten Setup-Vertrag oder existiert nicht mehr. `make test-web` und `make lint` bestehen.

#### WP-03 — Sync-Tests in fachliche Suiten zerlegen

**Ziel:** Die große `sync.test.ts` so aufteilen, dass Zuständigkeit und Fehlerursache einer Suite schnell erkennbar sind, ohne Testaussagen zu verändern.

**Spec vor Code?** Nein. Ausschließlich Umorganisation bestehender Tests und Fixtures.

**Dateien:**
- **Anlegen:** `web/src/sync/syncEngine.test.ts`, `syncEngineCorruption.test.ts`, `syncInstanceMeta.test.ts`, `syncEngineWritePath.test.ts`, `syncEngineLimits.test.ts`, `announcement.test.ts`, `safeUrl.test.ts`. `syncTestFixtures.ts` nur, wenn mindestens zwei der neuen Integrationstestdateien dieselben Fixtures benötigen.
- **Ändern:** `web/src/sync/syncTransitions.test.ts`, falls der bestehende `ApiError.isEventLimitReached`-Test dorthin gehört; vorhandene Dateien `popularCurrencies.test.ts` und `syncTransitions.test.ts` ansonsten beibehalten.
- **Löschen:** `web/src/sync/sync.test.ts`, nachdem jeder Test genau einer neuen Suite zugeordnet und ausgeführt wurde.

**Umsetzung:** Bestehende Tests wie folgt zuordnen: Kernabläufe (Erstellen/Öffnen/Push/Pull/Konflikte) nach `syncEngine.test.ts`; beschädigte Events und Projektion/Snapshot-Recovery nach `syncEngineCorruption.test.ts`; Ankündigungen, Währungen, Legal-Links und Meta-Limits nach `syncInstanceMeta.test.ts`; Write-Path-Prüfungen nach `syncEngineWritePath.test.ts`; Event-Limit-/Ablauf- und Outbox-Aufräumfälle nach `syncEngineLimits.test.ts`. Parser für Ankündigungstext und sichere URLs kommen in ihre Modul-nahen Tests. Bestehende Beschreibungen/Assertions beim Verschieben erhalten; Fixture-Code nur bei realer Mehrfachnutzung teilen.

**Positivbeispiele:** `web/src/sync/syncTransitions.test.ts` und `popularCurrencies.test.ts` zeigen bereits Modul-nahe Testdateien mit passendem thematischem Scope.

**Definition of Done:** Kein bestehender Test fehlt oder wird doppelt ausgeführt; die Testnamen und Assertions bleiben inhaltlich erhalten; wiederverwendete Integration-Fixtures liegen an einer klaren Stelle. `make test-web` und `make lint` bestehen.

#### WP-04 — Domain-Tests in fachliche Suiten zerlegen

**Ziel:** `domain.test.ts` entlang der bereits getrennten Domain-Module auffindbar machen, ohne die fachlichen Assertions neu zu formulieren.

**Spec vor Code?** Nein. Ausschließlich Testorganisation.

**Dateien:**
- **Anlegen:** `web/src/domain/money.test.ts`, `split.test.ts`, `balances.test.ts`, `reducer.test.ts`, `projection.test.ts`, `validation.test.ts`.
- **Ändern:** Keine Produktivdateien; Test-Builder gegebenenfalls nur in der Suite belassen, die sie nutzt.
- **Löschen:** `web/src/domain/domain.test.ts`, nachdem alle Tests verschoben sind.

**Umsetzung:** Geldparsing/-formatierung nach `money.test.ts`, Split-Verteilung nach `split.test.ts`, Gesamtausgaben/Salden/Settlement-Minimierung nach `balances.test.ts`, Eventprojektion nach `reducer.test.ts`, inkrementelle Snapshots nach `projection.test.ts` und Domain-Validierungshelfer nach `validation.test.ts` verschieben. Überlaufprüfungen der jeweils geprüften Funktion zu deren Suite legen. Keine gemeinsame Test-Utility-Datei anlegen, solange keine mehrfach verwendeten Builder entstehen.

**Positivbeispiele:** `web/src/domain/eventRegistry.test.ts` zeigt die passende Nähe zwischen fachlichem Modul und thematisch begrenzter Suite; die Modulstruktur `money.ts`, `split.ts`, `balances.ts` und `reducer.ts` liefert die primären Zielgrenzen.

**Definition of Done:** Alle bisherigen Assertions sind weiterhin vorhanden und eindeutig zugeordnet; Suites lassen sich über ihre Namen dem getesteten Modul zuordnen; `make test-web` und `make lint` bestehen.

#### WP-05 — `GroupScreen` entlang Feed und Salden aufteilen

**Ziel:** Den Gruppen-Screen als Zustands-/Ablauf-Orchestrator lesbarer machen und umfangreiche, fachlich getrennte Tab-Inhalte aus der Komponente herauslösen.

**Spec vor Code?** Nein, solange sichtbare Inhalte, Navigation, Sync-/Undo-Verhalten und Accessibility unverändert bleiben. Eine gewünschte UX-Abweichung zuerst in `docs/ui.md` spezifizieren.

**Dateien:**
- **Anlegen:** `web/src/screens/group/ExpenseFeed.tsx` und `web/src/screens/group/BalancesPanel.tsx`.
- **Ändern:** `web/src/screens/GroupScreen.tsx`; bei Bedarf `web/src/screens/groupViewModel.test.ts` nur für neue, dort ausgelagerte reine Ableitungen.
- **Löschen/Verschieben:** Keine bestehenden Dateien.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den nächsten UI-Fokus setzen.

**Umsetzung:** `ExpenseFeed` übernimmt Gesamtausgaben-Zeile, Empty State, gerenderte Eintragszeilen und Windowing samt Callback-Props. `BalancesPanel` übernimmt vorgeschlagene Ausgleichszahlungen und Teilnehmer-Salden. Tabs, Header/Sync-Status, Sheet-Zustände, Mutationen und Undo bleiben in `GroupScreen`; vermeiden, fachliche Seiteneffekte in Präsentationskomponenten zu verschieben.

**Positivbeispiele:** `web/src/screens/groupViewModel.tsx` hält reine Status-/Formatierungsableitungen außerhalb des JSX. `web/e2e/feed-windowing.spec.ts`, `core-journey.spec.ts` und `accessibility.spec.ts` decken relevante bestehende Verhaltensverträge ab.

**Definition of Done:** Die neuen Komponenten besitzen schmale, typisierte Props und keine eigene Sync-/Storage-Orchestrierung; Tabs und Fokussteuerung bleiben barrierefrei. Die genannten E2E-Abläufe bleiben erfolgreich; `make test-web`, `make test-e2e` und `make lint` bestehen.

#### WP-06 — Split-UI aus `ExpenseSheet` extrahieren

**Ziel:** Die Darstellung der drei Split-Modi aus `ExpenseSheet` in eine kohärente Komponente verschieben und das Sheet auf grundlegende Expense-Felder sowie Formularablauf konzentrieren.

**Spec vor Code?** Nein, sofern alle drei Split-Modi und ihre Bedienung unverändert bleiben. UI-Änderungen zuerst in `docs/ui.md` festhalten.

**Dateien:**
- **Anlegen:** `web/src/components/ExpenseSplitEditor.tsx`, `web/e2e/expense-form.spec.ts`.
- **Ändern:** `web/src/components/ExpenseSheet.tsx`; `web/src/components/expenseValidation.test.ts` nur, wenn beim Extrahieren eine bisher ungetestete reine Ableitung ergänzt wird.
- **Löschen/Verschieben:** Keine bestehenden Dateien.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den nächsten UI-Fokus setzen.

**Umsetzung:** In `ExpenseSplitEditor` Split-Modus-Wahl, Equal-/Exact-/Shares-Zeilen, Live-Vorschau und Split-Fehlerdarstellung bündeln. Draft und Validierung bleiben in `expenseValidation.ts`; `ExpenseSheet` bleibt Eigentümer von Submit/Delete und reicht kontrollierte Werte, typisierte Callbacks sowie nötige Fokus-Schnittstellen durch. In `expense-form.spec.ts` den Exact-Split als Nutzerablauf absichern; der Default-Equal-Split ist bereits Teil der Gruppenflows, Shares werden in `core-journey.spec.ts` geprüft. Keine allgemeine Formularabstraktion einführen.

**Positivbeispiele:** `web/src/components/expenseValidation.ts` trennt bereits reine Split- und Validierungslogik von der Darstellung; `expenseValidation.test.ts` prüft alle Modi und Preview-Verhalten.

**Definition of Done:** Die Extraktion ändert weder Draft-/Submit-Verhalten noch Fehlerzuordnung, Beschriftungen, Fokus oder ARIA-Beziehungen. Unit-Tests decken alle drei Split-Modi ab, E2E deckt Equal-/Shares-Flows und den Exact-Split ab; `make test-web`, `make test-e2e` und `make lint` bestehen.

#### WP-07 — Verantwortung und Modulgrenze der `SyncEngine` entscheiden

**Ziel:** Festhalten, welche Aufgaben bewusst in der `SyncEngine` als Orchestrator bleiben und ob eine vorhandene Grenze eine konkrete, unabhängige Extraktion rechtfertigt. Keine Aufteilung allein zur Reduzierung der Zeilenzahl.

**Spec vor Code?** Ja, falls die Entscheidung eine dauerhafte Modulverantwortung oder Schnittstelle ändert: zuerst `docs/architecture.md` ergänzen, danach Code. Bei der Entscheidung, die bestehende Grenze beizubehalten, ist keine Spec-Änderung nötig.

**Entscheidung:** Die bestehende Grenze wird beibehalten. Die `SyncEngine` bleibt die orchestrierende Fassade für Gruppenanlage/-öffnung, lokale Projektion, Pull/Push-Lifecycle und gruppenweise Serialisierung; HTTP, Instanz-Metadaten, URL-/Sicherheitsprüfung und Sync-Fehlerklassifikation bleiben in spezialisierten Nachbarn. Keine Extraktion nur wegen Dateigröße.

Das Event-Limit begründet keinen eigenen „vollgelaufenen“ Lifecycle-Zustand; weiterhin bleibt `expired` die gemeinsame Nur-Lesen-Wirkung. Neue Zahler und zusätzliche Meta-Quellen sind derzeit keine Module, die eine neue Sync-Grenze rechtfertigen. Die mittel- bis langfristige verschlüsselte Link-Vault-/Recovery-Funktion erhält später eine gemeinsame Gruppenindex-Abstraktion für Import/Export und Vault, nicht jetzt einen vorgezogenen Schnitt in der `SyncEngine`.

**Dateien:**
- **Ändern:** `web/src/sync/engine.ts` nur, falls eine begründete Extraktion umgesetzt wird; `docs/architecture.md` nur, falls eine dauerhaft relevante Verantwortungsgrenze festgelegt wird.
- **Anlegen/Verschieben/Löschen:** Keine vorab festgelegten Dateien. Ein neues Modul wird erst nach Auswahl eines konkreten, unabhängig testbaren Ablaufs angelegt.
- **Testreferenz:** Die in WP-03 gegliederten Engine-Suiten; falls WP-07 vorher bearbeitet wird, `web/src/sync/sync.test.ts`.

**Umsetzung:** Methoden in Gruppen erfassen (Gruppenanlage/-öffnung, lokale Projektion, Sync-Zyklen, Metadaten) und gegen bestehende Nachbarn wie `apiClient.ts`, `syncTransitions.ts`, `announcement.ts`, `safeUrl.ts` und `InstanceMetaController` abgleichen. Eine Extraktion nur dann wählen, wenn sie ein eigenes Verantwortungsmodell und eine kleinere, stabile Schnittstelle ergibt. Die `SyncEngine` darf als Fassade/Orchestrator bestehen bleiben.

**Positivbeispiele:** `web/src/sync/apiClient.ts` kapselt den HTTP-Vertrag; `syncTransitions.ts` kapselt Fehlerklassifikation; `web/src/hooks/instanceMetaController.ts` besitzt bereits die UI-seitigen Meta-Refresh-/Race-Zuständigkeiten.

**Definition of Done:** Eine kurze, verbindliche Entscheidung ist in `docs/architecture.md` dokumentiert, falls sich eine Architekturgrenze ändert; bei einer Extraktion sind Ein-/Ausgaben typisiert und vorhandene Sync-Verträge durch Tests abgesichert. Bei Beibehaltung der Struktur ist der Grund festgehalten und es gibt keinen unnötigen Code-Refactor. `make test-web` und `make lint` bestehen, wenn Code geändert wurde.

#### WP-08 — Teilnehmerverwaltung aus `GroupSettingsSheet` extrahieren

**Ziel:** Teilnehmerliste und ihre Add/Rename/Delete-Interaktionen als eine eigenständige, test- und reviewbare UI-Verantwortung abgrenzen.

**Spec vor Code?** Nein, sofern Regeln und Interaktionen aus `docs/ui.md` unverändert bleiben. Abweichungen zuerst dort spezifizieren.

**Dateien:**
- **Anlegen:** `web/src/components/GroupParticipantsSection.tsx`.
- **Ändern:** `web/src/components/GroupSettingsSheet.tsx`; vorhandene Validierungs-/E2E-Tests nur bei nötiger Abdeckungsergänzung.
- **Löschen/Verschieben:** Keine bestehenden Dateien.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den nächsten UI-Fokus setzen.

**Umsetzung:** Teilnehmer hinzufügen, inline umbenennen, löschen und deren Listen-/Fehlerdarstellung in der neuen Section bündeln. `GroupSettingsSheet` bleibt für Öffnen/Schließen, Gruppenname, lokale Identitätswahl und Gruppenentfernung verantwortlich. Die Section erhält typisierte State- und Action-Props; bestehende Löschsperren und Busy-/Error-Zustände erhalten.

**Positivbeispiele:** `web/src/components/groupSettingsValidation.ts` und `groupSettingsValidation.test.ts` halten Participant-Regeln bereits unabhängig von UI. Die E2E-Fälle in `conflicts-and-undo.spec.ts`, `offline-lifecycle.spec.ts` und `accessibility.spec.ts` decken wichtige Teilnehmer-/Dialogflüsse ab.

**Definition of Done:** Teilnehmerregeln, Fokus, Labels/ARIA, Löschschutz und Fehlermeldungen bleiben gleich; bestehende betroffene E2E-Flows bestehen. `make test-web`, `make test-e2e` und `make lint` bestehen.

#### WP-09 — Transfer- und About-Bereiche aus `AppSettingsSheet` extrahieren

**Ziel:** Link-Import/-Export und About/Lizenzen als getrennte Verantwortungen darstellen, ohne die App-Einstellungen oder Gerätewechsel-UX zu verändern.

**Spec vor Code?** Nein, solange Ablauf und sichtbare Inhalte gleich bleiben. Änderungen an Import-/Export- oder About-UX zuerst in `docs/ui.md` spezifizieren.

**Dateien:**
- **Anlegen:** `web/src/components/AppSettingsTransferSection.tsx` und `web/src/components/AppSettingsAboutSection.tsx`.
- **Ändern:** `web/src/components/AppSettingsSheet.tsx`; `web/src/components/thirdPartyNotices.test.ts` und `web/e2e/about-and-legal.spec.ts` bzw. `link-transfer.spec.ts` nur, falls durch die Extraktion ein neuer Vertrag berührt wird.
- **Löschen/Verschieben:** Keine bestehenden Dateien.
- **Prozessdatei:** `scripts/snapshot.sh` am Paketabschluss auf den nächsten UI-Fokus setzen.

**Umsetzung:** Import-/Export-Steuerelemente, Feedback und zugehörige lokale Interaktion in die Transfer-Section verschieben. About-/Legal-/Lizenzdarstellung samt Drill-in in die About-Section verschieben. Der Sheet-Host behält Modal-Lebenszyklus und Sprachwahl; Zuständigkeit für Lade-/Fehlerzustände wird mit der jeweiligen Section gebündelt statt doppelt gehalten.

**Positivbeispiele:** `web/src/storage/linkTransfer.ts` kapselt Transferlogik außerhalb der UI; `web/src/components/thirdPartyNotices.ts` samt Test kapselt Lizenztextbeschaffung. `web/e2e/about-and-legal.spec.ts` und `link-transfer.spec.ts` prüfen die bestehenden Abläufe.

**Definition of Done:** Beide Sections haben schmale, typisierte Schnittstellen; Export-/Import-, Lizenz-, Legal-Link- und Sprachwahlverhalten bleiben unverändert. Relevante E2E-Tests bestehen; `make test-web`, `make test-e2e` und `make lint` bestehen.

`SettlementSheet` wird zunächst nicht allein wegen seiner Dateigröße zerlegt: Es bildet einen zusammenhängenden Erstellen-/Bearbeiten-/Nur-Lesen-Ablauf ab. WP-01 konsolidiert die dort tatsächlich geteilten Hilfen. Eine spätere Aufteilung braucht einen konkreten unabhängigen Verantwortungsbereich und einen passenden Regressionstest.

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