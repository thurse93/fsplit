# Arbeitsweise & Spielregeln

Dieses Dokument beschreibt **wie** wir in diesem Projekt zusammenarbeiten. Technische Entscheidungen, Architektur und
der konkrete Projektstand liegen getrennt in ihren jeweiligen Fach-Dateien im Repository.

## 1. Arbeitsmodell & Rollenverteilung

* **Git-Repo = einzige „Source of Truth“:** Code, Spezifikationen (`docs/`), Skripte (`scripts/`) und Status liegen
  gemeinsam als schlichte Text-/Markdown-Dateien im Repository. Alles bleibt jederzeit lokal und unabhängig nutzbar.
* **Notebook-Quellen = Langzeitgedächtnis (Modulares Snapshot-Modell, nur relevant für Gemini Notebooks):** Um den Kontext auch bei wachsender Codebasis
  kompakt und präzise zu halten, erzeugt `./scripts/snapshot.sh` getrennte, klar geschnittene Snapshots im
  git-ignorierten Ordner `snapshots/`. Im Gemini Notebook liegen immer `snapshots/meta.md`, das zur Phase passende
  Spec-Profil (`snapshots/specs.md` bzw. in Phase 4 schlank `snapshots/spec_ui.md`) sowie die **fokussierten
  Code-Snapshots**, die für das aktuelle Arbeitspaket wirklich gebraucht werden.
* **Chats = kurzlebige Werkbank:** Wir arbeiten iterativ im Dialog („Human in the Loop“) mit **einem frischen Chat pro
  kleinem, testbarem Arbeitspaket** statt in einem endlosen Gesamt-Chat.

## 2. Struktur im Repo & Quellen-Hygiene

Damit in jedem neuen Chat ohne langen Vorlauf klar ist, wo wir herkommen und was gerade dran ist, trennen wir die
Inhalte sauber nach Dateien im Git-Repository:

| Datei im Repo                                 | Aufgabe                                                                                                             | Wann aktualisieren?                                            |
|:----------------------------------------------|:--------------------------------------------------------------------------------------------------------------------|:---------------------------------------------------------------|
| `docs/ARBEITSWEISE.md` *(dieses Dokument)*    | Prozess, Rollen, Definition of Done, Regeln für Gemini                                                              | Nur wenn wir den Workflow selbst ändern                        |
| `docs/architecture.md`, `docs/protocol.md`, … | Verbindliche Entscheidungen, Schnittstellen und explizite *Anti-Goals* („wo wir herkommen“ & „was wir nicht bauen“) | Vor dem Coden und immer **vor** entsprechenden Code-Änderungen |
| `docs/roadmap.md`                             | Nur für Gemini Notebooks: Aktueller Fokus, aktive Notebook-Quellen, offene Arbeitspakete bekannte Bugs und der exakte nächste Schritt      | Am Ende jedes abgeschlossenen Chats                            |
| `scripts/snapshot.sh`                         | Nur für Gemini Notebooks: Erzeugt per `repomix` die modularen Snapshots unter `snapshots/` inkl. `UI_FOCUS_INCLUDE`                           | Bei Bedarf an Schnitt-/Ausschluss-Regeln oder neuem UI-Fokus   |

**Nur für Gemini-Notebooks: Snapshot-Profile (`snapshots/`):**

| Datei                        | Inhalt                                                                                                                                    | Einsatz im Notebook                                              |
|:-----------------------------|:------------------------------------------------------------------------------------------------------------------------------------------|:-----------------------------------------------------------------|
| `snapshots/meta.md`          | `ARBEITSWEISE.md`, `roadmap.md`, `Makefile`, `.gitignore`, `lefthook.yml`, `README.md`, Container-/Build-/Lint-Configs, `scripts/snapshot.sh` + `git ls-files` | **Immer aktiv** (nach jedem Commit ersetzen)                     |
| `snapshots/specs.md`         | `docs/architecture.md`, `docs/protocol.md`, `docs/ui.md`                                                                                  | Phase 1–3, Phase 5 oder bei Protokoll-/Architekturfragen         |
| `snapshots/spec_ui.md`       | Nur `docs/ui.md`                                                                                                                          | **Aktiv in Phase 4** (ersetzt `specs.md`, verhindert Abschneiden) |
| `snapshots/backend.md`       | `cmd/`, `internal/`, `web/embed.go` (ohne `*_test.go`)                                                                                    | Nur bei Backend-Arbeit, Bugs oder Phase 5                        |
| `snapshots/web_core.md`      | `web/src/{crypto,domain,storage,sync}/` im Volltext (ohne `*.test.ts`)                                                                    | Aktiv in Phase 3                                                 |
| `snapshots/web_core_api.md`  | Wie `web_core.md`, aber via `repomix --compress` auf Typen & exportierte Signaturen gekürzt                                               | Aktiv in Phase 4 (Vertrag für die UI-Schicht)                    |
| `snapshots/web_ui_shared.md` | Gemeinsame UI-Basis (`index.html`, `AppShell`, `BottomSheet`, `Icons`, App-/Context-/CSS-Dateien, i18n-Plumbing & `en.ts`; ohne Screens, Feature-Sheets & `de.ts`) | **Aktiv in Phase 4**                                             |
| `snapshots/web_ui_focus.md`  | Volltext nur der wenigen UI-Dateien des laufenden Arbeitspakets (`UI_FOCUS_INCLUDE` in `scripts/snapshot.sh`)                             | **Aktiv in Phase 4** (pro Arbeitspaket anpassen)                 |
| `snapshots/web_ui.md`        | Gesamte Frontend-UI im Volltext (nur auf Abruf: `./scripts/snapshot.sh web_ui`)                                                           | Nur bei Bedarf (Gesamt-Review / Phase 5)                         |
| `snapshots/web_i18n.md`      | Beide Sprachdateien `en.ts` & `de.ts` (nur auf Abruf: `./scripts/snapshot.sh web_i18n`)                                                   | Nur bei Übersetzungs-Audits oder Key-Refaktorings                |
| `snapshots/e2e.md`           | `web/e2e/` & `web/playwright.config.ts` (nur auf Abruf: `./scripts/snapshot.sh e2e`)                                                      | Nur bei E2E-Testarbeit (Phase 5)                                 |

**Nur für Gemini Notebooks: Hygiene-Regeln fürs Notebook:**

* **Schlankes Prinzip (Fokus + Verträge statt Monolithen):** Einzelne Snapshots bleiben möglichst deutlich unter
  `100 KB`, damit das Retrieval keine Dateiausschnitte verliert. In Phase 4 liegen statt des monolithischen `specs.md`
  und `web_ui.md` gezielt `spec_ui.md`, `web_core_api.md`, `web_ui_shared.md` und `web_ui_focus.md` im Notebook.
  Bereits fertige Screens/Sheets sowie `i18n/de.ts` bleiben draußen (`en.ts` dient in `web_ui_shared.md` als
  Key-Referenz; neue Keys werden trotzdem immer für beide Sprachen synchron geliefert). Unbeteiligte Schichten (z. B.
  `backend.md` während Phase 4) werden aus dem Notebook entfernt.
* **Keine Chat-Verläufe als Quelle:** Abgeschlossene Chats nicht als Quelle im Notebook belassen, damit lange
  Verläufe beim Quellenabruf keine kompakten Repo-Dateien (`Makefile`, `ARBEITSWEISE.md`, Code) verdrängen.
* **Tests standardmäßig draußen lassen:** Unit- und API-Tests (`*_test.go`, `*.test.ts`) fliegen pauschal aus den
  Code-Snapshots. Wird eine einzelne Testdatei ausnahmsweise benötigt, wird sie direkt im Chat eingefügt (oder für
  Playwright kurzfristig `snapshots/e2e.md` hochgeladen).
* **Striktes Ersetzen pro Snapshot-Typ:** Nach jedem getesteten Commit werden im Notebook **nur die tatsächlich
  geänderten** aktiven Snapshot-Dateien ersetzt (`spec_ui.md` bzw. `specs.md` also nur, wenn eine Fach-Spec geändert
  wurde) – niemals Versions-Leichen (`v1`, `v2`, `final`) parallel stehen lassen.
* **Keine Drift:** Lokale Hand-Korrekturen immer erst im Repo committen und die betroffenen Snapshots im Notebook
  aktualisieren, bevor der nächste Chat darauf aufbaut.

## 3. Ablauf pro Chat & Definition of Done

Jeder Chat folgt demselben festen Zyklus: **Scope klären → Umsetzen → Lokal testen → Erst dann übernehmen.**

1. **Start (Fokus & Abgrenzung):** Zu Beginn eines Chats benennen wir das konkrete Arbeitspaket aus der
   `docs/roadmap.md` (möglichst schon kurz im Startprompt) – und grenzen ab, was explizit **nicht** Teil dieses
   Chats ist.
2. **Umsetzung & Test:** Wir erarbeiten das Paket Schritt für Schritt und testen es lokal über die `Makefile`-Targets,
   bis es stabil läuft.
3. **Abschlusskriterien (Definition of Done):** Ein Chat gilt erst als abgeschlossen, wenn:
    * [ ] das Arbeitspaket lokal getestet ist und fehlerfrei läuft,
    * [ ] bei Schnittstellen- oder Designänderungen **zuerst die betroffene Spec** in `docs/` angepasst wurde und danach
      der Code,
    * [ ] `docs/roadmap.md` aktualisiert ist (Erledigtes abgehakt, aktive Notebook-Quellen geprüft, offene Punkte/Bugs
      notiert, nächster Schritt benannt) und bei einem neuen UI-Arbeitspaket `UI_FOCUS_INCLUDE` in `scripts/snapshot.sh`
      auf den nächsten Fokus umgestellt wurde,
    * [ ] der funktionierende Gesamtstand ins Git-Repo committed ist (keine ungetesteten oder kaputten Zwischenstände),
    * [ ] `./scripts/snapshot.sh` ausgeführt wurde und die geänderten aktiven Snapshot-Dateien im Notebook ersetzt
      (sowie bei Phasen- oder Profilwechsel nicht mehr benötigte Quellen entfernt bzw. auf `*_api.md` umgestellt) wurden.
4. **Übergabe:** Danach ist der Chat beendet. Der nächste Punkt aus der `docs/roadmap.md` startet in einem neuen,
   frischen Chat.

## 4. Verbindliche Regeln für Gemini (in jedem Chat)

* **Kontext aus den Snapshots ziehen:** Behandle `meta.md` und die aktiven Fach-Specs (`spec_ui.md` bzw. `specs.md`) als
  verbindlichen Vertrag. Bringe bereits verworfene Ansätze nicht erneut ins Spiel.
* **Erst Quellen prüfen, nicht unnötig nachfragen – und nicht raten:** Prüfe vor Rückfragen, ob eine benötigte Datei
  in den aktiven Snapshots (`meta.md`, `spec_ui.md`/`specs.md`, `web_core_api.md`, `web_ui_shared.md`, `web_ui_focus.md`)
  enthalten ist. Nur wenn eine für die Aufgabe relevante Datei ausschließlich im Datei-Index von `meta.md` steht (z. B.
  Tests, fertige Screens, `currencies.ts`, `de.ts`) oder in `*_api.md` komprimiert ist und die konkrete Implementierung
  benötigt wird, weise kurz darauf hin und bitte gezielt um den Ausschnitt statt zu raten.
* **i18n immer synchron liefern:** Auch wenn `web/src/i18n/de.ts` zur Kontext-Entlastung nicht im Standard-UI-Snapshot
  liegt, liefere neue oder geänderte Übersetzungs-Blöcke stets vollständig und synchron für **beide** v1-Sprachen
  (`en.ts` und `de.ts`).
* **Makefile zuerst:** Für Formatierung, Linting, Tests, Build und Dev-Server ausschließlich die Targets aus dem
  `Makefile` verwenden (`make format`, `make lint`, `make test-go`, `make test-web`, `make test-e2e`, `make build`,
  `make dev-api`, `make dev-web`) – keine direkten `cd web && npm run ...`-Kommandos vorschlagen.
* **Stack-Leitplanken (Preact 11):** Keine `JSX.TargetedEvent`-Typen verwenden (stattdessen Standard-DOM-Events wie
  `Event`/`KeyboardEvent` mit `event.currentTarget` nutzen) und bei `RefObject`-Props explizit `| null` zulassen.
* **Strikt im Scope bleiben:** Bearbeite ausschließlich das vereinbarte Arbeitspaket des aktuellen Chats – kein
  ungefragtes Umschreiben anderer Module, kein Over-Engineering, keine Nebenbaustellen.
* **Spec vor Code:** Widerspricht eine Idee oder Änderung einer bestehenden Spec, weise kurz darauf hin und schlage
  zuerst die Anpassung der entsprechenden Datei in `docs/` vor.
* **Ausgabeformat (direkt kopierbares Markdown):** Alle Vorschläge und Änderungen im Repository werden ausschließlich
  als direkt aus dem Chat kopierbares Markdown gerendert (mit eindeutigem Zielpfad und vollständigen kopierbaren
  Codeblöcken; bei Markdown-Dateien mit eigenen Codeblöcken in einem äußeren 4-Backtick-Block) – keine separaten
  Datei-Downloads oder Artefakte.
* **Code-Kommentare auf Englisch:** Alle Code-Kommentare und technischen Hinweise im Code (inkl. Doc-Kommentaren,
  Inline-Hinweisen und TODOs) sind ausschließlich auf Englisch zu verfassen. *(Die Chat-Kommunikation und die
  Konzept-Dokumentation in `docs/` bleiben davon unberührt auf Deutsch.)*
* **Klare Übergabe am Ende:** Sobald das Arbeitspaket umgesetzt und getestet ist, fasse am Ende kurz zusammen:
    1. welche Dateien im Repo vor dem Commit noch aktualisiert werden müssen (ggf. Specs, `docs/roadmap.md`,
       `UI_FOCUS_INCLUDE` in `scripts/snapshot.sh`),
    2. Erinnerung an Commit → `./scripts/snapshot.sh` → **konkrete Liste**, welche Snapshot-Dateien im Notebook
       ersetzt, neu hinzugefügt oder entfernt werden müssen,
    3. was der konkrete nächste Schritt für den nächsten frischen Chat ist.