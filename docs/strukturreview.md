# Strukturreview: Frontend und Tests

Datum: 2026-12-30, 11:00

## Kurzurteil

Das Frontend hat eine erkennbare Schichtung (`domain`, `crypto`, `storage`, `sync`, `screens`, `components`) und die Tests folgen ihr meist gut. Die größte Inkonsistenz ist nicht ein grundsätzlich uneinheitlicher Stil, sondern organisches Wachstum innerhalb einzelner Dateien: Einige Screens, Formulare und Tests bündeln inzwischen mehrere klar trennbare Aufgaben. Das Review ist eine Strukturaufnahme, keine Prüfung der fachlichen Korrektheit oder vollständigen Testabdeckung.

## Was als Vorlage taugt

- **Gute fachliche Grenzen:** `web/src/domain`, `web/src/crypto`, `web/src/storage` und `web/src/sync` trennen Kernlogik, Kryptografie, Persistenz und Netzwerkablauf. `web/src/screens/groupViewModel.test.ts` zeigt, wie Screen-Zustandsentscheidungen und Formatierung ohne UI isoliert testbar bleiben.
- **Formlogik ist bereits testbar ausgelagert:** `web/src/components/expenseValidation.ts` und `web/src/components/settlementValidation.ts` halten Drafts, Validierung und abgeleitete Werte außerhalb der großen JSX-Komponenten. Die jeweils direkt daneben liegenden Tests sind leicht auffindbar und benennen überwiegend konkretes Verhalten.
- **Tests sind im Allgemeinen präzise benannt:** Die Unit-Tests nutzen konsequent `describe`/`it`; E2E-Tests beschreiben Nutzerabläufe und prüfen reale Grenzen wie Offline-Verhalten, Gerätewechsel, Accessibility und PWA-Funktionen. `web/e2e/helpers.ts` bündelt wiederverwendbare Bedienabläufe, statt sie in jedem Szenario neu zu implementieren.
- **Explizite Zustandsmodelle:** Discriminated Unions für Bootstrap-, Gruppen- und Sync-Zustände machen Übergänge und Fehlerfälle sichtbar (z. B. `web/src/app.tsx`, `web/src/sync/engine.ts`). Das ist eine gute Grundlage, um Module zu teilen, ohne Zuständigkeiten über untypisierte Flags zu verteilen.

## Verbesserungsfelder

### 1. Große UI-Komponenten nach Verantwortung aufteilen — hohe Priorität

`web/src/components/ExpenseSheet.tsx` (1.114 Zeilen) enthält Formularzustand, Session-Initialisierung, Teilnehmer-/Split-Logik, Validierungsdarstellung und mehrere umfangreiche UI-Zweige. `web/src/screens/GroupScreen.tsx` (1.022 Zeilen) koordiniert Sync, Tabs, Feed, Undo und mehrere Sheets. Auch `web/src/components/GroupSettingsSheet.tsx` (709), `AppSettingsSheet.tsx` (667) und `SettlementSheet.tsx` (641) sind groß.

Das erschwert Änderungen, weil Zustandsübergänge und Darstellung einer Funktion über lange Komponenten verteilt sind und Reviewende beim Lesen viele unabhängige Abläufe gleichzeitig im Kopf behalten müssen. Bei künftigen Änderungen zunächst nach stabilen Verantwortungen schneiden: etwa Feed-/Balance-Ansichten und Header in `GroupScreen`, beziehungsweise Split-Modus-Abschnitte in `ExpenseSheet`. Orchestrierung und gemeinsame Zustände sollten im Screen/Formular bleiben; nicht jedes JSX-Fragment braucht ein eigenes Modul. Als erster Schritt bieten sich Extraktionen mit klaren Props und unveränderter UX an.

### 2. Breite Unit-Testdateien in thematische Suiten zerlegen — hohe Priorität

`web/src/sync/sync.test.ts` umfasst 2.321 Zeilen: Neben dem Sync-Lifecycle mit großem `MockServer` liegen dort Parser für Ankündigungen und URLs, Write-Path-Validierung, Metadatenlimits und Event-Limit-/Ablaufverhalten (u. a. ab Zeile 1.597). `web/src/domain/domain.test.ts` umfasst 1.109 Zeilen und testet acht Themenbereiche – von Geldformatierung und Splits bis zu Projektionen und Snapshot-Validierung.

Die `describe`-Blöcke sind bereits gute natürliche Schnittstellen. Sie können schrittweise in thematische Dateien wandern (z. B. Sync-Lifecycle, Metadaten/Parser und Ablaufgrenzen); gemeinsame Server-/Storage-Fixtures gehören dann in gezielte Test-Utilities. So werden Fehlermeldungen, Ownership und spätere Änderungen lokaler, ohne Tests künstlich nach Zeilenzahl aufzuteilen. Die große fachliche Breite von `domain.test.ts` ist etwas kohärenter, sollte aber ebenfalls in Geld/Salden und Projektion/Snapshot aufgeteilt werden.

### 3. Wiederholte Form-Hilfen gezielt vereinheitlichen — mittlere Priorität

`web/src/components/ExpenseSheet.tsx:53` und `web/src/components/SettlementSheet.tsx:42` enthalten dieselbe `focusAndScroll`-Implementierung. Beide Komponenten wiederholen außerdem das Muster zur Session-Initialisierung sowie Übersetzungen von Geldfehlern und Formatierung von Teilnehmern (`ExpenseSheet.tsx:94–160`, `SettlementSheet.tsx:83–137`). Das ist ein konkreter Driftpunkt, sobald Accessibility- oder Fehlerdarstellung geändert wird.

Die stabil gemeinsamen Hilfen sollten klein und gezielt ausgelagert werden; die fachlich unterschiedlichen Drafts und Formularzustände sollten nicht in eine generische „Form Engine“ gezwungen werden. Zusätzlich importiert `settlementValidation.ts` Datumsfunktionen aus `expenseValidation.ts`. Diese Abhängigkeit in Richtung einer anderen Formulardomäne ist unnötig; gemeinsame Datumshilfen gehören in ein neutrales Modul.

### 4. Sync-Engine als mögliche nächste Modulgrenze beobachten — mittlere Priorität

`web/src/sync/engine.ts` ist mit 1.424 Zeilen der größte produktive TypeScript-Baustein. Die Klasse koordiniert neben dem Sync-Ablauf auch Gruppenanlage/-öffnung, Entschlüsselung/Projektion sowie Fehler- und Lifecycle-Übergänge; spezialisierte Nachbarn wie `apiClient`, `announcement`, `safeUrl` und `syncTransitions` zeigen bereits erste sinnvolle Extraktionen.

Nicht weiter aufteilen, nur weil die Datei groß ist. Bei Änderungen aber prüfen, ob klar abgegrenzte Abläufe (etwa Remote-Metadaten oder das Laden/Validieren von Projektionen) unabhängig testbar sind und eine eigene Zuständigkeit erhalten können. `sync.test.ts` sollte dabei parallel nach den oben genannten fachlichen Bereichen getrennt werden.

### 5. Dateiendung eines reinen View-Models korrigieren — niedrige Priorität

`web/src/screens/groupViewModel.tsx` enthält Statusableitungen und Formatierungsfunktionen, aber keine Preact-Komponente. Die `.tsx`-Endung verwischt damit die Grenze zwischen UI und reinem TypeScript; `.ts` wäre treffender und konsistent mit den anderen View-Model-/Helper-Modulen. Beim Umbenennen den Testimport und alle Aufrufer mitziehen.

### 6. Kleine Test- und Abdeckungsfragen pragmatisch behandeln — niedrige Priorität

`web/src/smoke.test.ts` prüft im Wesentlichen `1 + 1` und die Verfügbarkeit von WebCrypto. Der Test dokumentiert damit Testumgebung statt App-Verhalten; falls WebCrypto-Setup nicht separat abgesichert werden muss, ist er entbehrlich. Umgekehrt gibt es keine erkennbaren isolierten Preact-Komponententests: Für die großen, zustandsreichen Sheets könnten gezielte Komponenten-Tests künftig Feedback zwischen Unit- und E2E-Ebene liefern. Das ist kein pauschaler Auftrag, E2E-Flows zu duplizieren; nur Interaktionen ergänzen, die sich mit bestehender E2E-Abdeckung langsam oder schwer diagnostizierbar testen lassen.

## Sinnvolle Reihenfolge für Folgearbeit

Die aus dem Review abgeleiteten, detaillierten und priorisierten Arbeitspakete sowie ihre verbindliche Reihenfolge werden ausschließlich in `docs/roadmap.md` gepflegt, damit es dafür nur eine maßgebliche Quelle gibt.
