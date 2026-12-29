* **Aktuelle Phase:** Abschluss v1
* **Aktive Notebook-Quellen:** <Pause zum Füllen von Abschnitt A>
* **Exakter nächster Schritt:** <Pause zum Füllen von Abschnitt A>

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Paket  | Spec vor Code? | Abhängig von | Kurzbeschreibung |
| :---   | :--- | :--- | :--- |

### Arbeitspakete

#### WP-00: <Titel>

- **Spec vor Code?:** <Ja / Nein (mit kurzer Begründung)>
- **Betroffene Dateien:**
  - Produktion: <keine / `pfad/zur/dateiA.tsx`, `pfad/zur/dateiB.go`, ...>
  - Doku: <keine / `docs/dokuseite.md`, ..>
  - Tests: <keine / `pfad/zum/testA.test.ts`, `pfad/zum/testB_test.go`, ...>
- **Benötigte Notebook-Quellen:**
  - Snapshot-Profile: <`meta.md`, `spec.md`, ...>
  - `web_ui_focus`: `UI_FOCUS_INCLUDE="pfad/zur/fokusdatei.ts,pfad/zur/anderenFokusdatei.tsx"`
  - Manuell im Chat: <kein / `pfad/zur/date`, ...>
- **Start-Briefing für den Umsetzungs-Chat:** <Knappe aber vollständige Beschreibung der Aufgabe>
- **Verifikation (Definition of Done):** <`make lint`, `make test-web`, ... / Neuer Test: `einTest.test.ts` → „prüfe XY ab“>

---

## Abschnitt B: Architektur- & Wartbarkeits-Notizen für Post-v1

1. **Event-Schema und Validierung zentralisieren**
   - **Betroffene Stellen:** `web/src/domain/types.ts`, `web/src/domain/validation.ts`, `web/src/domain/reducer.ts`, `web/src/sync/engine.ts`, `docs/protocol.md` §3.2.
   - **Warum es später wehtut:** Multi-Payer-UI und neue Eventtypen müssen heute Typen, Validierung, Reducer und Pending-Overlay parallel erweitern; Drift zwischen Schema und Projektion ist vorprogrammiert.
   - **Sinnvoller Zeitpunkt/Hebel:** Vor dem ersten Multi-Payer-UI-Paket eine zentrale Event-Schema-Tabelle/Validator-Schicht einführen, in der neue Eventtypen nur einmal registriert werden.

2. **i18n-Namespaces und Key-Parität für weitere Sprachen/RTL**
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