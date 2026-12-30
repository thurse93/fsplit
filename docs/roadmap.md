* **Aktuelle Phase:** v1-Abschlussstand vereinheitlicht
* **Exakter nächster Schritt:** Kein aktives Arbeitspaket; Post-v1-Themen bleiben im Backlog

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Abgeschlossenes Paket | Status | Ergebnis |
| :--- | :--- | :--- |
| **WP-10** | ✅ Erledigt | Gerätewechsel-Import ist atomar; Import-/Export-Storagefehler werden lokalisiert sichtbar gemacht. |
| **WP-11** | ✅ Erledigt | Geworfene Lade-/Sync-/Storagefehler hinterlassen keinen falschen Status „Synchronisiert“; lokale Daten bleiben sichtbar. |
| **WP-12** | ✅ Erledigt | Teststrategie und Abschlussstatus sind mit dem geprüften Gesamtstand synchronisiert. |

### Aktive Abschlussarbeiten

Keine. Die v1-Abschlusschecks werden über die folgenden Makefile-Targets ausgeführt:

* `make test` — Go- und Vitest-Testschichten sowie die Chromium-Playwright-Suite
* `make lint` — Go-Formatierung und Vet sowie Frontend-Format-, ESLint- und TypeScript-Prüfung
* `make test-go-postgres` — PostgreSQL-Store-Contract-Tests, mit Docker als Fallback oder gegen `FSPLIT_TEST_POSTGRES_DSN`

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
