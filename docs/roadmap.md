* **Aktuelle Phase:** Contribution-, CI- und Release-Workflow nach `docs/ci.md` umsetzen
* **Exakter nächster Schritt:** WP-17 – Betrieb und Dokumentation abschließen

---

## Abschnitt A: Priorisierte Arbeitspakete

### Übersichtstabelle

| Arbeitspaket | Status | Ergebnis |
| :--- | :--- | :--- |
| **WP-13: PR-CI** | ✅ Erledigt | Schlanke, sichere PR-Prüfungen mit Caching auf GitHub Actions. |
| **WP-14: Dependency-Management** | ✅ Erledigt | Dependabot erstellt Update- und, soweit unterstützt, Sicherheits-PRs; Merge bleibt manuell. |
| **WP-15: Release-Kandidat** | ✅ Erledigt | Manueller vollständiger Testlauf baut ein eindeutig nachgewiesenes Multi-Arch-Staging-Image. |
| **WP-16: Release** | ✅ Erledigt | Manueller Freigabelauf veröffentlicht das geprüfte Image unverändert samt GitHub Release. |
| **WP-17: Betrieb und Dokumentation** | ⬜ Offen | Staging-Zugang, Ressourcenpflege und GitHub-Einstellungen sind geprüft und dokumentiert. |

### Offene Arbeitspakete

`docs/ci.md` ist die fachliche Grundlage für alle Pakete. Die folgenden Punkte konkretisieren deren Umfang und
Abschlusskriterien; es werden noch keine Workflows durch diese Roadmap eingerichtet.

#### WP-13: PR-CI

* Linux-Workflow für PRs mit `make lint`, `make test-go`, `make test-web` und `make test-e2e` einrichten;
  Toolchain-Versionen mit `go.mod`, Lockfile und Dockerfile abstimmen.
* Go- und npm-Caches, minimale Token-Rechte und Abbruch überholter PR-Läufe umsetzen. PostgreSQL und WebKit
  bleiben dem Kandidatenlauf vorbehalten.
* **Abschluss:** Erfolgreiche und fehlschlagende Prüfungen sowie Ausführung für Fork- und Dependabot-PRs
  geprüft; keine Secrets oder Veröffentlichungsrechte im PR-Kontext.

#### WP-14: Dependency-Management

* Dependabot für Go, npm, Docker und GitHub Actions sowie Dependency Graph, Alerts und Security Updates
  konfigurieren. Routine-Updates sinnvoll gruppieren; der Maintainer merged selbst.
* Gepinnte Docker-/Actions-Referenzen und deren tatsächliche Update-Erkennung prüfen; die Abdeckung der
  PostgreSQL- und Playwright-Testimages klären und verbleibende Grenzen dokumentieren.
* **Abschluss:** Unterstützte Update-PRs und Sicherheitseinstellungen überprüft; Lücken und das Vorgehen bei
  nicht automatisch behebbaren Alerts sind sichtbar dokumentiert.

#### WP-15: Release-Kandidat

* Manuellen Kandidatenlauf für eine geplante finale Version und einen festen Default-Branch-Commit einrichten.
  Vor dem Image-Build `make lint`, `make test-go`, `make test-go-postgres`, `make test-web`,
  `make test-e2e` und `make test-e2e-webkit` erfolgreich ausführen; PostgreSQL und WebKit jeweils einmal.
* Multi-Arch-Image für `linux/amd64` und `linux/arm64` nach GHCR veröffentlichen, amd64-Image per Healthcheck
  prüfen und Commit, Version, Run/Attempt und Manifest-Digest als Kandidatennachweis bereitstellen.
* **Abschluss:** Erfolgreicher Kandidat ist auf Staging per Digest nutzbar; fehlgeschlagene oder abgebrochene
  Läufe sind nicht freigabefähig. Fehlerfälle und Retry-/Attempt-Zuordnung sind geprüft.

#### WP-16: Release

* Nach WP-15 manuellen Freigabelauf implementieren, der den erfolgreichen Kandidaten und seinen Nachweis prüft.
  Kein erneuter Build und keine erneute Ausführung der teuren Tests.
* Dasselbe Multi-Arch-Manifest mit Versions-Tag und `latest` versehen; Git-Tag auf dem Kandidaten-Commit sowie
  GitHub Release mit generierten Release Notes, Lizenzdateien und Prüfsummen erstellen.
* **Abschluss:** Digest-Gleichheit ist geprüft; widersprüchliche oder abgelaufene Nachweise, Versionskonflikte,
  parallele Releases und Wiederanläufe nach Teilfehlern sind sicher behandelt und überprüft.

#### WP-17: Betrieb und Dokumentation

* Nach WP-15 und WP-16 privaten Staging-Zugang, Digest-Pull, Retention und sichere Image-Bereinigung sowie
  Billing und Budgets prüfen; `README.md` und Contribution-Hinweise an die tatsächlichen Abläufe anpassen.
* Repository-/GHCR-Sichtbarkeit und Branch Protection für die Public-Schaltung vorbereiten; Einschränkungen
  des privaten Free-Repositories berücksichtigen.
* **Abschluss:** Der Release-Ablauf ist praktisch nachvollziehbar und dokumentiert. Einstellungen, die erst nach
  Public-Schaltung geprüft oder aktiviert werden können, sind als konkrete Nacharbeiten festgehalten.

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
