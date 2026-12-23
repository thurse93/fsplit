# Arbeitsweise & Spielregeln

Dieses Dokument beschreibt **wie** wir in diesem Projekt zusammenarbeiten. Technische Entscheidungen, Architektur und
der konkrete Projektstand liegen getrennt in ihren jeweiligen Fach-Dateien im Repository.

## 1. Arbeitsmodell & Rollenverteilung

* **Git-Repo = einzige „Source of Truth“:** Code, Spezifikationen (`docs/`), Skripte (`scripts/`) und Status liegen
  gemeinsam als schlichte Text-/Markdown-Dateien im Repository. Alles bleibt jederzeit lokal und unabhängig nutzbar.
* **Notebook-Quelle = Langzeitgedächtnis (1-Datei-Modell):** Sobald das lokale Git-Repo existiert, liegt im Gemini
  Notebook dauerhaft nur **eine einzige Quelle** – die gebündelte `repo_snapshot.md` (enthält Doku und Code zusammen).
  So laufen Spezifikationen und Code nie auseinander.
* **Chats = kurzlebige Werkbank:** Wir arbeiten iterativ im Dialog („Human in the Loop“) mit **einem frischen Chat pro
  kleinem, testbarem Arbeitspaket** statt in einem endlosen Gesamt-Chat.

## 2. Struktur im Repo & Quellen-Hygiene

Damit in jedem neuen Chat ohne langen Vorlauf klar ist, wo wir herkommen und was gerade dran ist, trennen wir die
Inhalte sauber nach Dateien im Git-Repository:

| Datei im Repo                                 | Aufgabe                                                                                                             | Wann aktualisieren?                                            |
|:----------------------------------------------|:--------------------------------------------------------------------------------------------------------------------|:---------------------------------------------------------------|
| `docs/ARBEITSWEISE.md` *(dieses Dokument)*    | Prozess, Rollen, Definition of Done, Regeln für Gemini                                                              | Nur wenn wir den Workflow selbst ändern                        |
| `docs/architecture.md`, `docs/protocol.md`, … | Verbindliche Entscheidungen, Schnittstellen und explizite *Anti-Goals* („wo wir herkommen“ & „was wir nicht bauen“) | Vor dem Coden und immer **vor** entsprechenden Code-Änderungen |
| `docs/roadmap.md`                             | Erledigte Meilensteine, aktueller Fokus, bekannte Bugs und der exakte nächste Schritt                               | Am Ende jedes abgeschlossenen Chats                            |
| `scripts/snapshot.sh`                         | Erzeugt per `repomix` die komplette `repo_snapshot.md` (inklusive `docs/` und Code)                                 | Nur bei Bedarf an den Ausschluss-Regeln                        |

**Hygiene-Regeln fürs Notebook:**

* **Genau eine Snapshot-Quelle:** Nach jedem getesteten Commit wird die bisherige `repo_snapshot.md` im Notebook
  **ersetzt** – niemals mehrere Versionen (`v1`, `v2`, `final`) parallel stehen lassen.
* **Einmaliges Aufräumen nach dem Repo-Start:** Sobald das Git-Repo steht, alle Dateien (inklusive
  `docs/ARBEITSWEISE.md` und `scripts/snapshot.sh`) committed sind und die erste `repo_snapshot.md` hochgeladen
  wurde, werden die vorläufigen Einzel-Quellen und Roh-Chats aus dem Notebook entfernt.
* **Keine Drift:** Lokale Hand-Korrekturen immer erst im Repo committen und eine frische `repo_snapshot.md` ins Notebook
  laden, bevor der nächste Chat darauf aufbaut.

## 3. Ablauf pro Chat & Definition of Done

Jeder Chat folgt demselben festen Zyklus: **Scope klären → Umsetzen → Lokal testen → Erst dann übernehmen.**

1. **Start (Fokus & Abgrenzung):** Zu Beginn eines Chats legen wir fest, welches konkrete Arbeitspaket aus der
   `docs/roadmap.md` dran ist – und was explizit **nicht** Teil dieses Chats ist.
2. **Umsetzung & Test:** Wir erarbeiten das Paket Schritt für Schritt und testen es lokal, bis es stabil läuft.
3. **Abschlusskriterien (Definition of Done):** Ein Chat gilt erst als abgeschlossen, wenn:
    * [ ] das Arbeitspaket lokal getestet ist und fehlerfrei läuft,
    * [ ] bei Schnittstellen- oder Designänderungen **zuerst die betroffene Spec** in `docs/` angepasst wurde und danach
      der Code,
    * [ ] `docs/roadmap.md` aktualisiert ist (Erledigtes abgehakt, offene Punkte/Bugs notiert, nächster Schritt
      benannt),
    * [ ] der funktionierende Gesamtstand ins Git-Repo committed ist (keine ungetesteten oder kaputten Zwischenstände),
    * [ ] `./scripts/snapshot.sh` ausgeführt und die bestehende `repo_snapshot.md` im Notebook durch die neue ersetzt
      wurde.
4. **Übergabe:** Danach ist der Chat beendet. Der nächste Punkt aus der `docs/roadmap.md` startet in einem neuen,
   frischen Chat.

## 4. Verbindliche Regeln für Gemini (in jedem Chat)

* **Kontext aus dem Snapshot ziehen:** Behandle die im Snapshot enthaltenen `docs/`-Specs und `docs/roadmap.md` als
  verbindlichen Vertrag. Bringe bereits verworfene Ansätze nicht erneut ins Spiel.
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
    2. Erinnerung an Commit → `./scripts/snapshot.sh` → `repo_snapshot.md` im Notebook ersetzen,
    3. was der konkrete nächste Schritt für den nächsten frischen Chat ist.