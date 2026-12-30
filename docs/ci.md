# CI und Releases

Dieses Dokument beschreibt den Betrieb der implementierten Workflows. Maßgeblich für Details sind
`.github/workflows/`, `.github/dependabot.yml`, `Makefile` und `scripts/publish-release.sh`.
GitHub-Einstellungen und der Staging-Zugang müssen außerhalb des Repositories eingerichtet und geprüft werden.

## Zusammenarbeit und Prüfungen

Der Default-Branch `main` ist die Integrationslinie. Eigene Änderungen kann der Maintainer direkt pushen;
externe Beiträge und Dependabot-Updates kommen per Pull Request (PR). Merge und Release erfolgen bewusst manuell.

`PR-CI` läuft bei PRs ohne Pfadfilter und führt `make lint`, `make test-go`, `make test-web` und
`make test-e2e` (Chromium) aus. Überholte Läufe desselben PRs werden abgebrochen. Der Workflow erhält nur
`contents: read` und benötigt keine Secrets. Direkte Pushes starten keinen entsprechenden PR-Lauf.
Ein grüner PR ist **keine vollständige Release-Prüfung**: PostgreSQL und WebKit laufen erst im Kandidatenlauf.

Der manuelle Workflow `Release Candidate` prüft auf einem festen Default-Branch-Commit zusätzlich
`make test-go-postgres` und `make test-e2e-webkit`, bevor er ein Image baut. PostgreSQL läuft isoliert über
`scripts/dev-postgres.sh`; WebKit nutzt standardmäßig ein zur installierten Playwright-Version passendes
Container-Image. `make test` allein umfasst beide zusätzlichen Suiten nicht.

## Kandidat und Release

1. Unter **Actions → Release Candidate → Run workflow** den Default-Branch wählen und die geplante finale
   Version im Format `vMAJOR.MINOR.PATCH` eingeben, z. B. `v1.2.3`. Vorabversionen und Build-Metadaten sind
   nicht zulässig. Die Version wird bereits ins Frontend des Kandidaten eingebaut; eine Änderung der Version
   oder des Commits erfordert einen neuen Kandidaten.
2. Der Lauf führt die vollständigen Prüfungen aus, veröffentlicht anschließend ein Multi-Arch-Image für
   `linux/amd64` und `linux/arm64` als `ghcr.io/thurse93/fsplit:staging-<run-id>-<attempt>` und prüft das
   veröffentlichte amd64-Image über `/healthz`. ARM64 wird dabei nicht auf nativer Hardware getestet.
   Nur ein vollständig erfolgreicher Lauf ist freigabefähig. Seine Zusammenfassung und das Artefakt
   `candidate-proof-<run-id>-<attempt>` enthalten Commit, Version, Run-ID, Attempt und Manifest-Digest.
3. Das Image auf Staging **per Manifest-Digest** deployen und dort prüfen (siehe unten). Ein fehlgeschlagener
   oder abgebrochener Lauf darf auch bei bereits gepushtem Image nicht freigegeben werden.
4. Unter **Actions → Release → Run workflow** `main`, die Kandidaten-Run-ID und den erfolgreichen Attempt
   eingeben. Der Freigabelauf prüft Lauf, Nachweis, Commit, Version und GHCR-Manifest und verlangt, dass der
   Kandidaten-Commit noch in der `main`-Historie enthalten ist. Spätere Commits werden nicht mitveröffentlicht.
   `DEFAULT_BRANCH` in `release.yml` ist auf `main` festgelegt und muss bei einer Umbenennung angepasst werden.
5. Ohne erneuten Build oder Test erhält dasselbe Manifest die Tags `vMAJOR.MINOR.PATCH` und `latest`.
   Der Workflow prüft deren Digest, erstellt den Git-Tag auf dem Kandidaten-Commit und ein GitHub Release mit
   generierten Release Notes. `LICENSE`, `THIRD_PARTY_NOTICES_GO.txt`, `THIRD_PARTY_NOTICES_WEB.txt` und
   `SHA256SUMS` stammen aus dem Image; die automatisch erzeugten Quellarchive sind nicht in `SHA256SUMS`
   enthalten. Commit und Digest stehen in der Zusammenfassung des Freigabelaufs.

Kandidaten- und Freigabeläufe teilen sich eine Concurrency-Gruppe. Ein vorhandener Versions-Tag darf nicht auf
einen anderen Commit oder Digest zeigen; `latest` darf nicht auf eine ältere Version zurückgesetzt werden.
Nach einem Teilfehler kann die Freigabe mit demselben Kandidaten erneut gestartet werden; widersprüchliche
vorhandene Ergebnisse führen zum Abbruch. Ein defektes Release wird durch eine neue Version ersetzt.
Der Nachweis ist für 30 Tage konfiguriert; eine niedrigere GitHub-Retention kann die Frist verkürzen.
Fehlt er oder ist er abgelaufen, ist ein neuer Kandidatenlauf nötig. Ein erneut gestarteter Kandidatenlauf
erhöht den Attempt; freigegeben werden kann nur der aktuelle erfolgreiche Attempt. Bis zur Freigabe müssen
auch das Staging-Tag und das zugehörige Manifest erhalten bleiben.

## Staging und GHCR

Das Paket `ghcr.io/thurse93/fsplit` kann unabhängig vom Repository privat oder öffentlich sein. Nach dem ersten
Push Paketsichtbarkeit, Repository-Verknüpfung und Actions-Zugriff in den Package Settings prüfen. Die Workflows
publizieren mit `GITHUB_TOKEN`; sie brauchen keinen persönlichen Schreib-Token.

Für einen privaten Pull benötigt der Staging-Server ein GitHub-Konto mit Leserechten auf das Paket und einen
[PAT (classic)](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-with-a-personal-access-token-classic)
mit `read:packages`. Token sicher bereitstellen, nicht ins Repository oder in die Shell-History schreiben,
und nach Möglichkeit einen Docker-Credential-Store verwenden. Auf dem Server beispielsweise:

```bash
# GHCR_TOKEN sicher aus einem Secret-Store bereitstellen; GHCR_USER ist das berechtigte GitHub-Konto.
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin
unset GHCR_TOKEN
docker pull ghcr.io/thurse93/fsplit@sha256:<manifest-digest>
```

In der Staging-Compose-Datei denselben Wert unter `image: ghcr.io/thurse93/fsplit@sha256:<manifest-digest>`
eintragen und mit `docker compose pull && docker compose up -d` deployen. `/healthz` und die Anwendung prüfen.
Digest aus der erfolgreichen Kandidaten-Zusammenfassung übernehmen, nicht aus einem beweglichen Tag.
Docker speichert Zugangsdaten ohne konfigurierten Credential-Store in seiner Konfigurationsdatei; Zugriff
darauf beschränken, Token regelmäßig erneuern und bei Nichtgebrauch mit `docker logout ghcr.io` entfernen.
Für ein öffentliches Paket ist ein anonymer Pull möglich; separat ohne gespeicherte Anmeldung prüfen.

### Aufbewahrung und Bereinigung

Actions-Artefakte, Caches und GHCR-Versionen regelmäßig prüfen; der Docker-Build nutzt den Actions-Cache.
Fehlerberichte werden durch diese Workflows nicht gesondert hochgeladen. Die 30 Tage des Kandidatennachweises
sind kein Backup für ein freigegebenes Image.

GHCR fasst Tags einer Manifest-Version zusammen. **„Delete version“ löscht die ganze Package-Version und
damit alle daran hängenden Tags**, nicht nur ein einzelnes Staging-Tag. Vor einer Löschung in **Packages →
fsplit → View and manage all versions** Digest und sämtliche Tags prüfen: Niemals eine Version löschen, die
`latest`, einen Release-Tag oder einen noch benötigten Kandidaten trägt. Bei Unsicherheit nicht löschen;
auch ungetaggte Manifeste erst nach Prüfung ihrer Verwendung entfernen. Keine automatische Cleanup-Regel
aktivieren, die diese Invariante nicht sicher einhält.

## Abhängigkeiten und Sicherheit

Dependabot prüft wöchentlich montags Go-Module (`/`), npm (`/web`), Docker (`/`) und GitHub Actions (`/`).
Patch-/Minor-Versionsupdates werden für Go, npm und Actions gruppiert; Docker und Major-Updates bleiben
einzeln. Security Updates benötigen zusätzlich aktivierte GitHub-Einstellungen und entstehen bei unterstützten,
behebbaren Advisories unabhängig vom Wochenplan. Nicht jeder Alert erzeugt einen PR; Alerts und fehlgeschlagene
Updates manuell bearbeiten und PRs selbst prüfen und mergen.

Actions sind auf Commit-SHAs, Docker-Basisimages auf Tag und Digest gepinnt. Nach Einrichtung prüfen, ob
Dependabot die per `ARG` definierten Basisimages und die Actions tatsächlich erkennt. Das PostgreSQL-Testimage
in `scripts/dev-postgres.sh` und das dynamisch aus der Playwright-Version abgeleitete Testimage im `Makefile`
liegen nicht im Dockerfile-Scope und müssen gesondert auf Aktualität und Sicherheitsmeldungen geprüft werden.
Ein vollständiger Container-CVE-Scanner ist nicht eingerichtet.

## Repository-Einstellungen und Kosten

Für PRs sollen Force-Pushes verhindert und der Status **PR-CI / Lint and tests** verlangt werden, soweit die
gewählte Branch-Protection-Regel oder Ruleset-Konfiguration direkte Maintainer-Pushes weiterhin erlaubt.
Bei verpflichtendem PR muss dazu gegebenenfalls ein gezielter Maintainer-Bypass eingerichtet werden; dessen
Umfang und Wirkung auf Force-Push-Schutz prüfen. Keine verpflichtende zweite Review-Person vorgeben.
Die Verfügbarkeit hängt von Sichtbarkeit und Tarif ab;
im privaten GitHub-Free-Repository können Schutzregeln eingeschränkt sein. Bis dahin gelten sie organisatorisch;
der Kandidatenlauf bleibt unabhängig davon die Release-Schranke. Nach Public-Schaltung Repository- und
Package-Sichtbarkeit sowie Schutzregeln erneut prüfen.

Actions- und Packages-Nutzung, Cache-Speicher, Artifact-Retention sowie Billing-Budgets und Spending Limits
regelmäßig im Konto prüfen. Inklusivkontingente, Preise und die Sonderregel für Container Registry können sich
ändern; YAML allein garantiert weder Kostenfreiheit noch verfügbare Ressourcen.
