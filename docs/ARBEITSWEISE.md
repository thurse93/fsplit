# Arbeitsweise & Spielregeln

Dieses Dokument beschreibt **wie** wir in diesem Projekt zusammenarbeiten. Technische Entscheidungen, Architektur und
der konkrete Projektstand liegen getrennt in ihren jeweiligen Fach-Dateien im Repository.

## 1. Arbeitsmodell & Rollenverteilung

* **Git-Repo = einzige „Source of Truth“:** Code, Spezifikationen (`docs/`), Skripte (`scripts/`) und Status liegen
  gemeinsam als schlichte Text-/Markdown-Dateien im Repository. Alles bleibt jederzeit lokal und unabhängig nutzbar.
* **Notebook-Quellen = Langzeitgedächtnis (Modulares Snapshot-Modell):** Um den Kontext auch bei wachsender Codebasis
  kompakt und präzise zu halten, erzeugt `./scripts/snapshot.sh` getrennte, klar geschnittene Snapshots im
  git-ignorierten Ordner `snapshots/`. Im Gemini Notebook liegen immer nur `snapshots/docs.md` als fester Kern sowie
  die **1–2 Code-Snapshots**, die für die aktuelle Phase wirklich gebraucht werden.
* **Chats = kurzlebige Werkbank:** Wir arbeiten iterativ im Dialog („Human in the Loop“) mit **einem frischen Chat pro
  kleinem, testbarem Arbeitspaket** statt in einem endlosen Gesamt-Chat.

## 2. Struktur im Repo & Quellen-Hygiene

Damit in jedem neuen Chat ohne langen Vorlauf klar ist, wo wir herkommen und was gerade dran ist, trennen wir die
Inhalte sauber nach Dateien im Git-Repository:

| Datei im Repo                                 | Aufgabe                                                                                                             | Wann aktualisieren?                                            |
|:----------------------------------------------|:--------------------------------------------------------------------------------------------------------------------|:---------------------------------------------------------------|
| `docs/ARBEITSWEISE.md` *(dieses Dokument)*    | Prozess, Rollen, Definition of Done, Regeln für Gemini                                                              | Nur wenn wir den Workflow selbst ändern                        |
| `docs/architecture.md`, `docs/protocol.md`, … | Verbindliche Entscheidungen, Schnittstellen und explizite *Anti-Goals* („wo wir herkommen“ & „was wir nicht bauen“) | Vor dem Coden und immer **vor** entsprechenden Code-Änderungen |
| `docs/roadmap.md`                             | Erledigte Meilensteine, aktueller Fokus, aktive Notebook-Quellen, bekannte Bugs und der exakte nächste Schritt      | Am Ende jedes abgeschlossenen Chats                            |
| `scripts/snapshot.sh`                         | Erzeugt per `repomix` die modularen Snapshots unter `snapshots/`                                                    | Nur bei Bedarf an Schnitt- oder Ausschluss-Regeln              |

**Snapshot-Profile (`snapshots/`):**

| Datei                       | Inhalt                                                                                       | Einsatz im Notebook                             |
|:----------------------------|:---------------------------------------------------------------------------------------------|:------------------------------------------------|
| `snapshots/docs.md`         | Alle `docs/*.md`, `Makefile`, `go.mod`, `web/package.json`, `scripts/snapshot.sh` + kompletter `git ls-files`-Index | **Immer aktiv** (fester Kern)                   |
| `snapshots/backend.md`      | `cmd/`, `internal/`, `web/embed.go` (ohne `*_test.go`)                                       | Nur bei Backend-Arbeit, Bugs oder Phase 5       |
| `snapshots/web_core.md`     | `web/src/{crypto,domain,storage,sync}/` im Volltext (ohne `*.test.ts`)                       | Aktiv in Phase 3                                |
| `snapshots/web_core_api.md` | Wie `web_core.md`, aber via `repomix --compress` auf Typen & exportierte Signaturen gekürzt  | Aktiv in Phase 4 (Vertrag für die UI-Schicht)   |
| `snapshots/web_ui.md`       | `web/index.html` & `web/src/` ohne Kernlogik, Tests, Zweitsprache (`de.ts`) & `currencies.ts` | Aktiv in Phase 4                                |
| `snapshots/e2e.md`          | `web/e2e/` & `web/playwright.config.ts` (nur auf Abruf: `./scripts/snapshot.sh e2e`)         | Nur bei E2E-Testarbeit (Phase 5)                |

**Hygiene-Regeln fürs Notebook:**

* **Schlankes Prinzip (1× Volltext + Verträge):** Maximal **ein** aktiver Arbeitsbereich liegt im Volltext im Notebook
  (z. B. `web_core.md` in Phase 3 oder `web_ui.md` in Phase 4). Fertige, aber genutzte Schichten liegen nur komprimiert
  vor (`web_core_api.md`); unbeteiligte Schichten (z. B. `backend.md` während Phase 3/4) werden aus dem Notebook
  entfernt.
* **Tests standardmäßig draußen lassen:** Unit- und API-Tests (`*_test.go`, `*.test.ts`) fliegen pauschal aus den
  Code-Snapshots. Wird eine einzelne Testdatei ausnahmsweise benötigt, wird sie direkt im Chat eingefügt (oder für
  Playwright kurzfristig `snapshots/e2e.md` hochgeladen).
* **Striktes Ersetzen pro Snapshot-Typ:** Nach jedem getesteten Commit werden im Notebook **nur die tatsächlich
  geänderten** aktiven Snapshot-Dateien ersetzt – niemals Versions-Leichen (`v1`, `v2`, `final`) parallel stehen
  lassen.
* **Keine Drift:** Lokale Hand-Korrekturen immer erst im Repo committen und die betroffenen Snapshots im Notebook
  aktualisieren, bevor der nächste Chat darauf aufbaut.

## 3. Ablauf pro Chat & Definition of Done

Jeder Chat folgt demselben festen Zyklus: **Scope klären → Umsetzen → Lokal testen → Erst dann übernehmen.**

1. **Start (Fokus & Abgrenzung):** Zu Beginn eines Chats legen wir fest, welches konkrete Arbeitspaket aus der
   `docs/roadmap.md` dran ist – und was explizit **nicht** Teil dieses Chats ist.
2. **Umsetzung & Test:** Wir erarbeiten das Paket Schritt für Schritt und testen es lokal, bis es stabil läuft.
3. **Abschlusskriterien (Definition of Done):** Ein Chat gilt erst als abgeschlossen, wenn:
    * [ ] das Arbeitspaket lokal getestet ist und fehlerfrei läuft,
    * [ ] bei Schnittstellen- oder Designänderungen **zuerst die betroffene Spec** in `docs/` angepasst wurde und danach
      der Code,
    * [ ] `docs/roadmap.md` aktualisiert ist (Erledigtes abgehakt, aktive Notebook-Quellen geprüft, offene Punkte/Bugs
      notiert, nächster Schritt benannt),
    * [ ] der funktionierende Gesamtstand ins Git-Repo committed ist (keine ungetesteten oder kaputten Zwischenstände),
    * [ ] `./scripts/snapshot.sh` ausgeführt wurde und die geänderten aktiven Snapshot-Dateien im Notebook ersetzt
      (sowie bei Phasenwechsel nicht mehr benötigte Quellen entfernt bzw. auf `*_api.md` umgestellt) wurden.
4. **Übergabe:** Danach ist der Chat beendet. Der nächste Punkt aus der `docs/roadmap.md` startet in einem neuen,
   frischen Chat.

## 4. Verbindliche Regeln für Gemini (in jedem Chat)

* **Kontext aus den Snapshots ziehen:** Behandle die in `docs.md` enthaltenen Specs und `docs/roadmap.md` als
  verbindlichen Vertrag. Bringe bereits verworfene Ansätze nicht erneut ins Spiel.
* **Nicht raten bei ausgeblendetem Code:** Wenn eine für die aktuelle Aufgabe relevante Datei nur im Datei-Index von
  `docs.md` oder nur komprimiert in `*_api.md` sichtbar ist und deren konkrete Implementierung für eine sichere
  Aussage benötigt wird, weise kurz darauf hin und bitte gezielt um den entsprechenden Ausschnitt statt zu raten.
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
    1. welche Dateien im Repo vor dem Commit noch aktualisiert werden müssen (ggf. Specs, `docs/roadmap.md`),
    2. Erinnerung an Commit → `./scripts/snapshot.sh` → **konkrete Liste**, welche Snapshot-Dateien im Notebook
       ersetzt, neu hinzugefügt oder entfernt werden müssen,
    3. was der konkrete nächste Schritt für den nächsten frischen Chat ist.