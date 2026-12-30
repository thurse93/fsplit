# Contribution-, CI- und Release-Konzept

**Status:** Teilweise implementiert. WP-13 richtet die PR-CI ein; Kandidaten-, Release-, Dependency- und
Betriebsabläufe werden in späteren Arbeitspaketen umgesetzt.

## Ziele und Leitplanken

* Ein einzelner Maintainer kann Änderungen direkt verwalten; externe Contributions laufen über Pull Requests (PRs).
  Keine Pflicht zu einem zweiten Review, keine Release-Branches und kein automatischer Merge.
* Releases entstehen nur auf ausdrückliche Entscheidung des Maintainers, unabhängig von der Anzahl der Merges.
* Vor **jedem Image-Build eines Release-Kandidaten** laufen alle unten aufgeführten Prüfungen für denselben Commit.
  PostgreSQL und WebKit laufen dabei genau einmal; das finale Release baut und testet den Kandidaten nicht erneut.
* Staging und Produktion verwenden dasselbe Image, identifiziert über seinen Digest. Ein Deployment auf den
  Staging-Server bleibt zunächst ein manueller Schritt.
* GitHub Actions, GHCR, GitHub Releases und Dependabot genügen; keine zusätzlichen kostenpflichtigen Dienste.

## Ausgangslage

Es gibt noch keine GitHub-Workflows oder Dependabot-Konfiguration. Maßgeblich sind `Makefile`, `go.mod`,
`web/package-lock.json`, `Dockerfile` und `web/playwright.config.ts`. Das Dockerfile baut das Frontend und ein
statisches Go-Binary und bettet das Frontend ein. Die App-Version wird dabei über das Build-Argument `VERSION`
ins Frontend geschrieben; sie kann nachträglich nicht durch Umbenennen eines Image-Tags geändert werden.

`make test` umfasst Go-, Web- und Chromium-Tests, **nicht** PostgreSQL und WebKit. Diese beiden Suiten müssen
deshalb explizit eingeplant werden. Formatierende beziehungsweise verändernde Befehle wie `make format`,
`lint:fix` und Watch-Modi sind keine zusätzlichen CI-Prüfungen.

## Zusammenarbeit und PR-CI

Der Default-Branch ist die einzige Integrationslinie. Der Maintainer kann für kleine eigene Änderungen direkt
pushen; ein PR ist auch für eigene Änderungen sinnvoll, aber nicht vorgeschrieben. Externe Beiträge und
Dependabot-Updates kommen per PR. Der Maintainer entscheidet selbst über Review, Merge und Release-Zeitpunkt.

Bei jedem PR gegen den Default-Branch läuft auf einem normalen GitHub-gehosteten Linux-Runner:

1. `make lint` – Go-Formatprüfung und `go vet`, Prettier, ESLint und TypeScript.
2. `make test-go` – Go-Tests mit Race-Detector, ohne PostgreSQL-DSN.
3. `make test-web` – Vitest.
4. `make test-e2e` – Build und Playwright/Chromium.

PostgreSQL und WebKit laufen bewusst erst beim Release-Kandidaten. Ein grüner PR bedeutet also **nicht**, dass
bereits die vollständige Release-Matrix ausgeführt wurde. Keine pauschalen Pfadfilter: Auch Änderungen an
Build-, Test- oder CI-Konfiguration können die Prüfungen beeinflussen. Überholte PR-Runs desselben PRs dürfen
abgebrochen werden. Ein Push auf den Default-Branch löst keinen zweiten identischen PR-Lauf aus; für direkte
Pushes ist der vollständige manuelle Kandidatenlauf die Release-Schranke.

Nach der Veröffentlichung des Repositories soll Branch Protection mindestens Force-Pushes verhindern und den
PR-CI-Status für PR-Merges verlangen, soweit dies mit dem gewünschten direkten Maintainer-Push vereinbar ist.
Keine Review-Anzahl vorgeben, die einen Solo-Maintainer blockiert. GitHub-Free-Schutzfunktionen sind im privaten
Repository eingeschränkt: Bis zur Veröffentlichung gelten diese Regeln gegebenenfalls nur organisatorisch; die
Release-Schranke darf sich nicht auf Branch Protection verlassen.

## Kandidat, Staging und Release

### 1. Kandidatenlauf manuell starten

Der Maintainer startet einen `workflow_dispatch` auf dem Default-Branch und gibt die **geplante finale**
SemVer-Version an, z. B. `v1.2.3`. Der Lauf fixiert den konkreten Default-Branch-Commit und verwendet durchgehend
diesen SHA; er darf nicht unbemerkt auf einen anderen Branch oder ein anderes Checkout-Ref ausweichen.

Vor dem Image-Build müssen alle folgenden Targets erfolgreich sein, ohne `continue-on-error` und ohne
Release-relevante, als erfolgreich behandelte Skips:

| Prüfung | Ausführung im Kandidatenlauf |
| :--- | :--- |
| Lint, Formatprüfung, Typen | `make lint` |
| Go inklusive Race-Detector | `make test-go`, **ohne** PostgreSQL-DSN |
| PostgreSQL-Store-Tests | `make test-go-postgres` einmal, mit isoliertem PostgreSQL |
| Web-Tests | `make test-web` |
| Chromium E2E | `make test-e2e` |
| WebKit E2E | `make test-e2e-webkit` einmal, standardmäßig im zum Lockfile passenden Playwright-Container |

Die Einzelziele werden statt `make test` aufgerufen, damit keine Suite versehentlich doppelt läuft. Der bestehende
PostgreSQL-Fallback verwendet `scripts/dev-postgres.sh` und dessen rollen-/schemaisolierte Einrichtung. Die
Playwright-Container-Version wird wie im Makefile aus der installierten `@playwright/test`-Version abgeleitet.
CI muss fehlschlagen, wenn PostgreSQL oder WebKit nicht tatsächlich ausgeführt werden können. Normale
Playwright-Retries bei Fehlschlägen bleiben zulässig.

Erst nach diesen Prüfungen baut der Lauf das Dockerfile für `linux/amd64` und `linux/arm64` und veröffentlicht
den Kandidaten in `ghcr.io/thurse93/fsplit`, z. B. als `:staging-<run-id>-<attempt>`. Das Tag ist eindeutig
pro Versuch, aber der **Digest des Multi-Arch-Manifestes** ist die maßgebliche Identität. Der Build setzt
`VERSION=v1.2.3`, `REVISION=<Commit-SHA>` und `CREATED`; deshalb zeigt bereits Staging die geplante finale
Version an, **nicht** `v1.2.3-rc.1`. Der eindeutige Staging-Tag kennzeichnet den Kandidaten. Ein gesondertes
GitHub-Prerelease oder Git-RC-Tag ist nicht nötig.

Ein leichter Smoke-Test startet das tatsächlich veröffentlichte amd64-Image und prüft `/healthz`; er ersetzt
keine der Testsuiten. ARM64 wird cross-kompiliert und veröffentlicht, aber nicht durch diesen Smoke-Test auf
nativer ARM-Hardware validiert. Der erfolgreiche Lauf stellt Commit-SHA, finale Version, Workflow-Run-ID und
Attempt, Image-Referenz und Manifest-Digest gemeinsam als kleines, eindeutig benanntes Actions-Artefakt und in
der Run-Zusammenfassung bereit. Erst ein vollständig erfolgreicher Lauf ist ein freigabefähiger Kandidat.

Der Maintainer deployt auf Staging **per Digest**, prüft dort nach eigenem Ermessen und entscheidet anschließend
bewusst über die Veröffentlichung. Soll ein neuer Commit enthalten sein oder die geplante Version geändert
werden, erfordert das einen neuen Kandidatenlauf. Ein fehlgeschlagener oder abgebrochener Lauf darf auch dann
nicht freigegeben werden, wenn er bereits ein Image gepusht hat.

### 2. Finale Veröffentlichung manuell starten

Ein zweiter manueller Workflow erhält die ID und den Attempt des erfolgreichen Kandidatenlaufs. Er liest dessen
Nachweis, statt einem frei eingegebenen Digest oder einem beweglichen Staging-Tag zu vertrauen. Vor jeglicher
Veröffentlichung prüft er:

* Der Lauf stammt aus **diesem Repository und dem vorgesehenen Kandidaten-Workflow**, wurde manuell für den
  Default-Branch gestartet und ist vollständig erfolgreich; der angegebene Attempt und das Artefakt passen.
* Commit, Version und Digest im Nachweis passen zum Kandidaten und zum tatsächlich in GHCR vorhandenen Manifest.
  Der Commit ist weiterhin Teil der Geschichte des Default-Branches. Neue Merges seit dem Kandidaten sind erlaubt,
  aber nicht Teil dieses Releases; die Zusammenfassung weist darauf hin.
* Die Version ist eine gültige finale Version; Git-Tag, Image-Tag und Release sind noch nicht anderweitig
  vergeben oder stammen identisch aus einem vorherigen Teilversuch dieses Releases. `latest` würde nicht durch
  ein älteres Release zurückgesetzt. Fehlende, abgelaufene oder widersprüchliche Nachweise führen zum Abbruch;
  dann muss ein neuer Kandidat gebaut werden.

Der Workflow erstellt den Git-Tag `v1.2.3` auf **genau diesem Commit**, versieht das vorhandene Multi-Arch-Image
ohne Rebuild mit `:v1.2.3` und `:latest` und überprüft, dass beide Tags auf denselben Manifest-Digest wie der
Kandidat zeigen. Anschließend erstellt er das klassische GitHub Release mit automatisch generierten Release
Notes seit dem vorherigen Release; der Maintainer kann sie vor beziehungsweise nach Veröffentlichung ergänzen.
Release Notes nennen Commit und Image-Digest.

Als Release-Inhalt dienen die automatisch von GitHub bereitgestellten Quellcode-Archive sowie explizit
hochgeladene Lizenz-/Third-Party-Notice-Dateien aus dem Kandidaten-Image und eine `SHA256SUMS`-Datei für diese
hochgeladenen Dateien. Separate native Binary-Downloads sind zunächst **kein** zugesagtes Distributionsformat;
das veröffentlichte Produkt ist das Container-Image. Für die Dateien wird der Inhalt aus dem bestehenden Image
entnommen, nicht neu gebaut. Die GitHub-Quellarchive sind automatisch generierte Downloads, keine selbst
hochgeladenen Assets, und werden von dieser Prüfsummendatei nicht erfasst.

Staging- und Release-Läufe werden so synchronisiert, dass parallele Veröffentlichungen keine Tags überschreiben.
Finale Versionstags werden niemals auf einen anderen Commit oder Digest umgesetzt. Bei teilweisem Fehler darf ein
erneuter Lauf nur identische, bereits vorhandene Ergebnisse übernehmen und fehlende Schritte ergänzen; bei
Abweichungen bricht er sichtbar ab. Das konkrete Wiederanlaufverhalten wird bei der Implementierung getestet.
Ein defektes Release wird durch eine neue Version korrigiert, nicht durch stilles Überschreiben.

Der Kandidatennachweis wird z. B. **30 Tage** als Actions-Artefakt aufbewahrt. Danach ist ein neuer Kandidatenlauf
nötig. Staging-Tags und ungenutzte Image-Versionen werden regelmäßig aufgeräumt; freigegebene Digests und ihre
Release-Tags bleiben erhalten. Insbesondere darf das Löschen eines alten Staging-Tags nicht versehentlich eine
Version löschen, auf die ein Release-Tag verweist.

## Dependency- und CVE-Management

Die Umsetzung für WP-14 liegt in `.github/dependabot.yml`. Wöchentlich prüfen Go-Module, npm-Abhängigkeiten,
Docker-Basisimages und GitHub Actions auf neue Versionen. Patch-/Minor-Updates werden je Ökosystem gebündelt;
Major-Updates bleiben einzeln prüfbar. Sicherheits-PRs werden von Dependabot zusätzlich unabhängig vom Wochenplan
für unterstützte Advisories erstellt; der Maintainer merged weiterhin manuell.

Actions-Referenzen sind in `pr-ci.yml` auf vollständige Commit-SHAs gepinnt. Die Docker-Basisimages in
`Dockerfile` sind mit Digest plus Tag gepinnt.

Das dynamische Playwright-Testimage in `Makefile` und das PostgreSQL-Testimage in `scripts/dev-postgres.sh` sind von dieser Konvention ausgenommen.

Dependabot erhält wöchentliche **Version Updates** für Go-Module (`/`), npm (`/web`), Docker (`/`) und
GitHub Actions (`/`). Patch-/Minor-Updates können je Ökosystem gebündelt werden; Major-Updates bleiben zur
einfacheren Prüfung einzeln. Der Maintainer merged jeden PR selbst. Lockfiles werden mit aktualisiert; CI
installiert das Frontend reproduzierbar mit `npm ci`.

Zusätzlich werden Dependency Graph, Dependabot Alerts und **Security Updates** aktiviert. Sicherheits-PRs
entstehen bei unterstützten, behebbaren Advisories unabhängig vom wöchentlichen Versionsplan. Sie werden nicht
absichtlich mit Routine-Updates verzögert; Benachrichtigungen und fehlgeschlagene Updates bleiben sichtbar.
Dependabot kann nicht jede transitive Schwachstelle automatisch beheben, nicht jeder Advisory enthält einen Fix,
und nicht jedes Ökosystem beziehungsweise Container-Basisimage ist durch Security Updates vollständig abgedeckt.
Ein Alert ohne automatischen PR muss manuell bearbeitet werden; ein Merge allein deployed keinen Fix.

Docker- und Actions-Referenzen sollen auf feste Digests beziehungsweise vollständige Commit-SHAs gepinnt und
durch Dependabot aktualisiert werden. Die Go-/Node-Versionen in CI und Dockerfile müssen zusammenpassen.
Bei der Umsetzung ist ausdrücklich zu verifizieren, dass Dependabot die über `ARG` eingebrachten Docker-Basisimages
und die tatsächlich verwendeten Action-Referenzen erkennt und Update-PRs dafür erstellt; andernfalls werden die
Definitionen auf unterstützte Standardformen umgestellt. Die PostgreSQL-Testimage-Referenz in
`scripts/dev-postgres.sh` und das dynamische Playwright-Image liegen nicht automatisch im Dockerfile-Scope:
Ihre Aktualisierung und Sicherheitsabdeckung sind gesondert zu prüfen, nicht stillschweigend anzunehmen.
Ein vollständiger Container-CVE-Scanner und dessen Pflege sind kein Ersatz für diese Update-PRs und zunächst
nicht Teil des Entwurfs.

## Ressourcen, Sicherheit und Betrieb

* Normale Linux-Runner, keine kostenpflichtigen Larger Runner oder dauerhaften Self-Hosted Runner. Go-Modul- und
  Build-Cache sowie npm-Download-Cache anhand von Toolchain und Lockfiles nutzen; kein `node_modules`-Cache.
  Docker-Build-Cache nur nutzen, wenn Messungen den Speicherbedarf rechtfertigen. Browser-Binaries nicht
  vorsorglich cachen; WebKit nutzt bereits das passende Container-Image.
* PR-CI und Kandidatenlauf sind getrennte Ereignisse: Ihre günstigen Prüfungen können sich wiederholen. Die
  teuren Suiten laufen nur im Kandidatenlauf, nicht im PR und nicht nochmals bei der Freigabe. E2E-Builds können
  durch bestehende Makefile-Abhängigkeiten mehrfach vorkommen; keine Tests überspringen, um Builds zu sparen.
* Keine zeitgesteuerten Volltests. Kurze Aufbewahrung für Fehlerberichte, Upload nur bei Fehlschlag; kleine
  Kandidatennachweise länger. Cache- und GHCR-Speicher regelmäßig überwachen und begrenzen.
* GitHub Free umfasst für private Repositories laut aktueller GitHub-Dokumentation ein monatliches
  Compute-Guthaben von 12 USD und 500 MB gemeinsamen Artifact-/Packages-Speicher; der Actions-Cache hat
  einen separaten Inklusivbereich von 10 GB pro Repository. Die tatsächliche Nutzung hängt auch von anderen
  Repositories und Diensten des Kontos ab. Laut GitHub sind Speicher und Traffic der Container Registry derzeit
  auch für private Images kostenlos; diese Sonderregel kann sich ändern. Standard-Runner für öffentliche Repositories sind kostenlos;
  Speicher-, Traffic- und sonstige Limits trotzdem beachten. Vor Public-Schaltung sind Releases und Testläufe
  daher besonders sparsam zu planen. Budget/Spending Limits und Usage-Dashboard prüfen: Bei ausgeschöpftem
  Kontingent können Läufe blockiert werden; eine dauerhafte Kostenfreiheit ist nicht allein durch YAML garantiert.
* Die PR-CI führt PR-Code ohne veröffentlichende Rechte und ohne Secrets aus. Der separate
  `pull_request_target`-Workflow für die Playwright-Erinnerung erhält `issues: write`, um Dependabot-PRs
  zu kommentieren; er checkt keinen PR-Code aus und führt ihn nicht aus. Ausschließlich die vertrauenswürdigen
  manuellen Publish-Jobs erhalten gezielt `packages: write` beziehungsweise `contents: write`.
  GHCR-Publishing nutzt `GITHUB_TOKEN`, keinen langlebigen persönlichen Schreib-Token. Caches enthalten keine
  Geheimnisse; unvertrauenswürdige PRs dürfen keine Release-Artefakte bereitstellen.
* GHCR-Paketsichtbarkeit und Repository-Verknüpfung nach dem ersten Push prüfen: Ein neues Paket kann zunächst
  privat sein. Für den privaten Staging-Pull benötigt der Server lesenden Zugriff; nach Public-Schaltung muss
  das Paket separat auf öffentliche Lesbarkeit geprüft werden.
* Copilot-Review ist optional und nie Merge- oder Release-Voraussetzung; Verfügbarkeit und mögliche Kosten
  hängen vom Tarif ab.

## Vorgeschlagene Arbeitspakete

1. **PR-CI:** Toolchain-Versionen und Installationsweg festlegen, schlanken PR-Workflow mit den vier günstigen
   Targets und Caches einrichten; Fork- und Dependabot-PRs sowie Fehlerfälle prüfen.
2. **Dependabot:** Ökosysteme und Security-Einstellungen konfigurieren, gruppierte Updates und tatsächliche
   Erkennung der Docker-/Actions-Referenzen prüfen; Lücken bei Testimages dokumentieren oder schließen.
3. **Kandidat:** Manuellen vollständigen Gate-Lauf, Multi-Arch-Build, GHCR-Push, Smoke-Test und eindeutig
   gebundenen Nachweis implementieren. Fehlschläge und Retry/Attempt-Zuordnung gezielt prüfen.
4. **Release:** Manuellen Freigabelauf mit Nachweisprüfung, unveränderter Digest-Promotion, Tag, Release Notes,
   Assets und sicherem Wiederanlauf implementieren. Mismatch-, Ablauf- und parallele Release-Fälle prüfen.
5. **Betrieb:** Staging-Pull und Zugang, Bereinigung, Billing/Retention sowie Public-Sichtbarkeit und
   Branch Protection dokumentieren und praktisch überprüfen. `README.md` und Contribution-Hinweise an die
   tatsächlich implementierten Abläufe anpassen.

## Referenzen

* [GitHub Actions: Abrechnung und Inklusivkontingente](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
* [GitHub Actions: Runner-Preise](https://docs.github.com/en/billing/reference/actions-runner-pricing)
* [GitHub Packages: Abrechnung und Container-Registry-Ausnahme](https://docs.github.com/en/billing/concepts/product-billing/github-packages)
* [Dependabot Security Updates und Grenzen](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-security-updates)
* [Dependabot: unterstützte Ökosysteme](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories)
* [GHCR: Authentifizierung, Sichtbarkeit und Digest](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
* [Branch Protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
