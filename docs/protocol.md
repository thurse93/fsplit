# Tech-Stack, Datenmodell, Krypto & Sync-Protokoll

Dieses Dokument spezifiziert verbindlich den technischen Stack, das Kryptographie-Protokoll, das Event- und
Domänenmodell sowie die HTTP-Schnittstelle von **fsplit**. Es konkretisiert die Leitprinzipien aus`docs/architecture.md`
und bildet den Vertrag zwischen Backend und Client.

---

## 1. Tech-Stack

### 1.1 Backend (Zero-Knowledge-Server)

* **Sprache & Runtime:** Go (aktuelle stabile Version, ≥ 1.27), ausgeliefert als einzelnes statisches Binary.
* **HTTP-Server:** Go-Standardbibliothek (`net/http` inkl. Method-/Pattern-Routing). Das gebaute Frontend wird über
  `embed.FS` direkt in das Binary eingebettet.
* **Persistenz:** Zwei sich gegenseitig ausschließende Backends in reinem Go (kein CGO erforderlich):
    * **SQLite (Standard):** WAL-Modus (`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`)
      über `modernc.org/sqlite`.
    * **PostgreSQL (optional, für horizontale Skalierung):** Direkter Pool-Zugriff über `github.com/jackc/pgx/v5`
      (`pgxpool`, ohne `database/sql`-Wrapper).
* **Abstraktion:** Sämtliche Datenbankzugriffe liegen hinter demselben schlanken Go-Interface (`Store`); die
  HTTP-Schicht bleibt vollständig backend-agnostisch.

### 1.2 Frontend (Local-First PWA)

* **Sprache & Build:** TypeScript (`strict: true`), Vite, `vite-plugin-pwa` (Workbox-basierter Service Worker mit
  stillen Hintergrund-Updates).
* **UI-Framework:** **Preact** – minimale Runtime (~4 kB), Standard-JSX, strikte Trennung zwischen UI-Schicht und
  frameworkfreier Kernlogik.
* **Styling:** Tailwind CSS unter strikter Verwendung logischer CSS-Eigenschaften (`ps-*`, `pe-*`, `ms-*`, `me-*`,
  `text-start`, `text-end`) für spätere RTL-Kompatibilität.
* **Lokaler Speicher:** **IndexedDB** über den minimalen Wrapper `idb` (robuster gegenüber iOS-PWA-Speichergrenzen und
  für Event-Log/Outbox besser geeignet als `localStorage`).
* **Kryptographie:** Ausschließlich native Browser-**WebCrypto API** (`crypto.subtle` und `crypto.getRandomValues`) –
  keine Drittanbieter-Kryptobibliotheken.

### 1.3 Teststrategie & Verantwortlichkeiten

Die Qualitätssicherung folgt einer schlanken **3-Schichten-Aufteilung** mit klar getrennten Zuständigkeiten – bewusst *
*ohne** zusätzlichen UI-Komponententest-Layer dazwischen:

| Schicht                          | Tooling                     | Was wird hier getestet? (Verantwortlichkeit)                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Bewusst **nicht** hier                                                                        |
|:---------------------------------|:----------------------------|:---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|:----------------------------------------------------------------------------------------------|
| **1. Backend-Unit- & API-Tests** | Go `testing` + `httptest`   | Gemeinsame `Store`-Contract-Tests gegen SQLite (Standard, immer aktiv) und PostgreSQL (optional über `FSPLIT_TEST_POSTGRES_DSN` gegen eine laufende Instanz, ohne Container-Testframeworks), TTL-Prüfung & Cleanup-Worker, HTTP-API-Vertrag, Auth & Anti-Enumeration (`404` statt `403`), Idempotenz bei Retries, Zombie-Gruppen-Schutz, Größenlimits (`400`/`413`), Config-Parsing (inkl. Ausschluss- & `*_FILE`-Regeln), Security-Header                                                               | Browser-Verhalten, Krypto-Klartexte, UI-Logik                                                 |
| **2. Client-Kernlogik-Tests**    | Vitest                      | UI-unabhängige Logik: WebCrypto/HKDF/AES-256-GCM-Testvektoren, URL-Fragment- & Link-Export/-Import-Validierung, strikte Zahlen-Eingabeparsing-Regeln, exakte Ganzzahl-Arithmetik & deterministische Rundung, minimaler Schuldenausgleich, Event-Reducer (LWW, Undo, Offline-Teilnehmer-Konflikt, Vorwärtskompatibilität), Sync-Engine (Lebenszyklus-Übergänge, Batching, Fehlerbehandlung), sicherer Announcement-Token-Parser                                                                           | DOM-Rendering, CSS/Layout, echtes Backend                                                     |
| **3. Browser-E2E-Tests**         | Playwright *(nur Chromium)* | Schlanke Critical-Path-Suite (~5–10 Tests) direkt gegen das **gebaute Go-Binary** (inkl. eingebettetem Frontend via `embed.FS`) und eine temporäre SQLite-DB: Integration & Security-Header, reale Browser-APIs (WebCrypto, IndexedDB, URL-Fragment, Service Worker) sowie Kern-User-Journeys inkl. Mehrgeräte- & Offline-Szenarien: Smoke-Test, Offline-Erstellung (`local_pending`) & Sync, Teilen/Öffnen auf Gerät B, Konflikt-Auflösung, `expired`/Read-Only, Undo nach Löschen, Link-Export/-Import | Detail-Randfälle von Arithmetik, Rundung oder Parsern (bereits durch Schicht 1 & 2 abgedeckt) |

---

## 2. Kryptographie- & Link-Protokoll (`v1`)

Sämtliche fachlichen Daten werden rein symmetrisch Ende-zu-Ende-verschlüsselt. Alle Kodierungen binärer Werte im
Protokoll nutzen **Base64URL ohne Padding** (RFC 4648 §5, Zeichenvorrat `[A-Za-z0-9_-]`).

### 2.1 Gruppenlink-Format

```text
https://<host>/#v1.<secret>
```

* **`v1.`**: Protokollversions-Präfix.
* **`<secret>`**: 32 kryptografisch zufällige Bytes (256 Bit, erzeugt via `crypto.getRandomValues`), Base64URL-kodiert
  ohne Padding (exakt 43 Zeichen).
* Da das Geheimnis im URL-Fragment (`#...`) steht, wird es vom Browser niemals in HTTP-Requests an den Server
  übermittelt.

### 2.2 Schlüsselableitung (HKDF-SHA-256)

Aus den rohen 32 Bytes des `<secret>` (Input Keying Material, IKM) leitet der Client deterministisch mittels *
*HKDF-SHA-256** (RFC 5869, `salt` = 32 Null-Bytes) drei streng getrennte Werte ab:

| Abgeleiteter Wert | HKDF `info` (UTF-8)      | Länge              | Verwendung                                                                          |
|:------------------|:-------------------------|:-------------------|:------------------------------------------------------------------------------------|
| **`groupId`**     | `fsplit:v1:group-id`     | 16 Bytes (128 Bit) | Base64URL-kodiert (22 Zeichen) als Gruppen-Identifier in der HTTP-API               |
| **`encKey`**      | `fsplit:v1:enc-key`      | 32 Bytes (256 Bit) | AES-256-GCM-Schlüssel (`extractable: false`) für Event-Payloads                     |
| **`accessToken`** | `fsplit:v1:access-token` | 32 Bytes (256 Bit) | Base64URL-kodiert (43 Zeichen) im HTTP-Header `Authorization: Bearer <accessToken>` |

* **Schutz gegen Log-Leaks:** Der Server speichert niemals den `accessToken` im Klartext, sondern ausschließlich dessen*
  *SHA-256-Hash** über die UTF-8-Bytes des Base64URL-Strings (`access_token_hash`, 32 Bytes). Vergleiche erfolgen in
  konstanter Zeit (`crypto/subtle.ConstantTimeCompare`). Selbst wenn eine `groupId` in Reverse-Proxy-Access-Logs
  sichtbar wird, sind ohne Kenntnis des Links weder Lese- noch Schreibzugriffe möglich.

### 2.3 Event-Verschlüsselung (AES-256-GCM)

Jedes Event wird einzeln verschlüsselt:

* **Algorithmus:** `AES-GCM` mit 256-Bit-`encKey` und 128-Bit-Authentifizierungs-Tag (16 Bytes).
* **Nonce (`iv`):** Pro Event exakt 12 frisch erzeugte zufällige Bytes (`crypto.getRandomValues`), Base64URL-kodiert (16
  Zeichen). Eine Nonce darf niemals wiederverwendet werden.
* **Klartext:** UTF-8-kodiertes JSON des Event-Payloads (Abschnitt 3.2).
* **Additional Authenticated Data (AAD):** UTF-8-Bytes des kanonischen Strings:
  ```text
  fsplit:v1|<groupId>|<eventId>
  ```
  Da weder `groupId` (Base64URL) noch `eventId` (UUIDv4) das Zeichen `|` enthalten, bindet dies den Ciphertext eindeutig
  an Protokollversion, Gruppe und Event-ID und verhindert Replay-/Umetikettierungs- sowie Cross-Group-Manipulationen.
* **Ciphertext (`payload`):** Ausgabe von WebCrypto `AES-GCM` (Ciphertext inklusive angehängtem 16-Byte-Auth-Tag),
  Base64URL-kodiert.

---

## 3. Event- & Domänenmodell

Die Synchronisation basiert auf einem **Append-Only Event-Log** pro Gruppe. Der Server kennt lediglich die äußere
Hülle (Envelope); die gesamte fachliche Projektion geschieht deterministisch im Client.

### 3.1 Event-Envelope (Server-seitig sichtbar)

```json
{
  "seq": 12,
  "eventId": "550e8400-e29b-41d4-a716-446655440000",
  "v": 1,
  "iv": "<16-zeichen-base64url>",
  "payload": "<base64url-ciphertext-mit-tag>"
}
```

* **`seq`**: Strikt monoton steigende, 1-basierte Ganzzahl pro Gruppe, ausschließlich vom Server bei Speicherung
  vergeben (fehlt bei noch nicht synchronisierten Outbox-Events).
* **`eventId`**: Clientseitig erzeugte UUIDv4 (`crypto.randomUUID()`), Kleinbuchstaben mit Bindestrichen. Dient der
  Idempotenz bei Netzwerk-Retries.
* **`v`**: Protokollversion des Events (aktuell `1`).

### 3.2 Verschlüsselte Event-Payloads (Klartext im Client)

Jeder entschlüsselte Payload ist ein JSON-Objekt mit `type` und `data`:

#### 1. `group.init` (Initialisierung der Gruppe – zwingend `seq = 1`)

```json
{
  "type": "group.init",
  "data": {
    "name": "Urlaub Italien 2026",
    "currencyCode": "EUR",
    "minorUnitDigits": 2,
    "createdAt": "2026-08-01T10:15:00Z"
  }
}
```

* `name`: 1–100 Zeichen (getrimmt).
* `currencyCode`: ISO-4217-Code (3 ASCII-Großbuchstaben, z. B. `EUR`, `USD`, `JPY`). Unveränderlich nach Anlage.
* `minorUnitDigits`: Ganzzahl `0..4` (z. B. `2` für EUR/USD, `0` für JPY). Wird direkt gespeichert, damit historische
  Gruppen unabhängig von externen Währungstabellen dauerhaft korrekt berechnet werden.

#### 2. `group.meta.update` (Umbenennen der Gruppe)

```json
{
  "type": "group.meta.update",
  "data": {
    "name": "Toskana 2026"
  }
}
```

#### 3. `participant.upsert` (Teilnehmer anlegen oder umbenennen)

```json
{
  "type": "participant.upsert",
  "data": {
    "participantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    "name": "Alex"
  }
}
```

* `participantId`: Stabile UUIDv4. Umbenennungen senden denselben Identifier mit neuem `name` (1–60 Zeichen, getrimmt).

#### 4. `participant.delete` (Teilnehmer löschen)

```json
{
  "type": "participant.delete",
  "data": {
    "participantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
  }
}
```

* Die UI erlaubt das Löschen nur, solange der Teilnehmer an keinem aktiven Eintrag beteiligt ist.

#### 5. `entry.upsert` (Ausgabe oder Ausgleichszahlung anlegen / vollständig ersetzen)

Jeder Eintrag wird als **unteilbare Einheit** geschrieben.

**Variante A – Ausgabe (`kind: "expense"`):**

```json
{
  "type": "entry.upsert",
  "data": {
    "entryId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "kind": "expense",
    "description": "Pizza & Wein",
    "date": "2026-08-02",
    "amount": 4550,
    "payers": [
      {
        "participantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
        "amount": 4550
      }
    ],
    "split": {
      "mode": "equal",
      "participants": [
        {
          "participantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
        },
        {
          "participantId": "7c9e6679-7425-40de-944b-e07fc1f90ae7"
        }
      ]
    },
    "updatedAt": "2026-08-02T20:10:00Z"
  }
}
```

* `description`: 1–200 Zeichen (getrimmt).
* `date`: Lokales Kalendardatum `YYYY-MM-DD` (vermeidet Zeitzonen-Verschiebungen).
* `amount`: Positive Ganzzahl (`1 .. 999_999_999_999`) in kleinsten Währungseinheiten.
* `payers`: Mindestens 1 Eintrag, eindeutige `participantId`s, jeder `amount > 0`, Summe aller
  `payers[].amount === entry.amount`. *(Die UI bedient in v1 einen einzelnen Zahler; das Datenmodell unterstützt mehrere
  Zahler ab Tag 1.)*
* `split.mode`:
    * `"equal"`: `participants` enthält `{ participantId }` (mind. 1, eindeutig).
    * `"exact"`: `participants` enthält `{ participantId, amount }` (`amount >= 0`, Summe `=== entry.amount`).
    * `"shares"`: `participants` enthält `{ participantId, shares }` (positive Ganzzahl `shares >= 1`, mind. 1 Eintrag).

**Variante B – Ausgleichszahlung (`kind: "settlement"`):**

```json
{
  "type": "entry.upsert",
  "data": {
    "entryId": "c2a8f7b0-1e4a-4c3b-9b5e-1d2c3b4a5e6f",
    "kind": "settlement",
    "date": "2026-08-05",
    "fromParticipantId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "toParticipantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    "amount": 2275,
    "note": "PayPal",
    "updatedAt": "2026-08-05T11:00:00Z"
  }
}
```

* `fromParticipantId !== toParticipantId`, `amount > 0`, `note` optional (0–200 Zeichen).

#### 6. `entry.delete` (Eintrag löschen – Tombstone)

```json
{
  "type": "entry.delete",
  "data": {
    "entryId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
  }
}
```

### 3.3 Deterministischer Reducer, Konfliktlösung & Undo

* **Projektion:** Alle bestätigten Server-Events werden strikt in aufsteigender `seq`-Reihenfolge reduziert; darauf
  aufbauend werden lokal noch nicht synchronisierte Outbox-Events in lokaler Erstellungsreihenfolge für die sofortige
  Anzeige angewendet.
* **Last-Write-Wins (LWW):** Ein `entry.upsert` überschreibt den vorherigen Zustand derselben `entryId` vollständig
  (inkl. Reaktivierung nach einem vorherigen `entry.delete`). Bei paralleler Offline-Bearbeitung gewinnt deterministisch
  die später beim Server eingetroffene Version (höhere `seq`).
* **Undo-Mechanik:** Das kurzfristige „Rückgängig“ nach dem Löschen erzeugt einfach ein neues `entry.upsert`-Event mit
  dem zuvor gesicherten Snapshot des Eintrags (kein separater Papierkorb, keine blockierte Outbox).
* **Offline-Konflikt bei Teilnehmer-Löschung:** Löscht Client A offline einen Teilnehmer `P`, während Client B offline
  eine Ausgabe für `P` anlegt, darf kein Datenverlust entstehen: Der Reducer markiert `P` als `deleted: true`, behält
  aber Namen und ID als Fallback-Auflösung bei, solange ein aktiver Eintrag `P` referenziert.
* **Vorwärtskompatibilität:** Unbekannte Event-Typen oder zusätzliche Felder innerhalb bekannter Events werden vom
  Reducer ohne Abbruch ignoriert.

---

## 4. Arithmetik, Rundung & Schuldenausgleich

Sämtliche Berechnungen erfolgen ausschließlich in **Ganzzahlen** (kleinste Währungseinheit) ohne Fließkomma-Arithmetik.

### 4.1 Deterministische Aufteilung (`split`)

* **`exact`:** Die gespeicherten Beträge werden direkt übernommen.
* **`equal`:** Bei Betrag $A$ und $n$ Beteiligten:
    1. Beteiligte aufsteigend lexikografisch nach `participantId` (ASCII/Codepoint-Sortierung) ordnen.
    2. Basisanteil $b = \lfloor A / n \rfloor$, Rest $r = A \bmod n$.
    3. Die ersten $r$ Beteiligten erhalten $b + 1$, die übrigen $b$.
* **`shares` (Größter-Rest-Verfahren / Hamilton):** Bei Betrag $A$, Gewichten $w_i \in \mathbb{N}^+$und $W = \sum w_i$
  (Zwischenprodukte mit `BigInt` berechnen):
    1. Basisanteil $b_i = \lfloor (A \cdot w_i) / W \rfloor$ und ganzzahliger Rest $r_i = (A \cdot w_i) \bmod W$.
    2. Rest-Cents $d = A - \sum b_i$ einzeln (+1) an die $d$ Beteiligten mit dem größten $r_i$ verteilen; bei
       identischem $r_i$ gewinnt die lexikografisch kleinere `participantId`.

### 4.2 Salden & Gesamtausgaben

* **Saldo pro Teilnehmer:**
    * Für jede aktive `expense`: Zahler erhalten `+payer.amount`, Beteiligte erhalten `-splitAmount`.
    * Für jede aktive `settlement`: `fromParticipantId` erhält `+amount` (Schuld sinkt), `toParticipantId` erhält
      `-amount` (Guthaben sinkt).
    * **Invariante:** Die Summe aller Salden in einer Gruppe beträgt immer exakt `0`.
* **Gesamtausgaben:** Summe über `amount` aller aktiven Einträge mit `kind === "expense"`. Einträge mit
  `kind === "settlement"` fließen explizit **nicht** ein.
* **Wertebereich (Safe-Integer-Grenze):** Gesamtausgaben sowie alle Zwischen- und Endsalden müssen innerhalb des
  exakten IEEE-754-Ganzzahlbereichs ($[-2^{53} + 1,\, 2^{53} - 1]$) bleiben. Ein Überlauf bricht die Projektion mit
  einem definierten Domänenfehler ab, statt stillschweigend Genauigkeit zu verlieren.

### 4.3 Minimaler Schuldenausgleich

Ziel ist die minimale Anzahl an Transfers zur vollständigen Begleichung aller Salden (deterministisch auf jedem Gerät):

1. Alle Teilnehmer mit Saldo `0` herausfiltern. Verbleiben $k$ Teilnehmer.
2. **Exakte Lösung für $k \le 16$:** Zerlegung der $k$ Salden in die maximale Anzahl disjunkter Teilmengen mit Teilsumme
   `0` mittels Bitmasken-DP ($2^{16} = 65\,536$ Zustände, Rechenzeit < 2 ms). Jede irreduzible Null-Summen-Teilmenge der
   Größe $m$ wird in exakt $m - 1$ Transfers aufgelöst.
3. **Skalierungs-Fallback für $k > 16$:** Zunächst exakte Gegenpaare ($s_a + s_b = 0$) direkt matchen (Tie-Breaking nach
   lexikografisch kleinerer `participantId`), danach deterministischer Greedy-Ausgleich (größter Schuldner zahlt an
   größten Gläubiger, Tie-Breaking nach `participantId`).
4. **Wertebereich:** Alle Eingabe-Salden müssen innerhalb des Safe-Integer-Bereichs (§4.2) liegen; andernfalls bricht
   die Berechnung mit einem definierten Domänenfehler ab.

---

## 5. Leitplanken & Technische Limits

| Parameter                             | Limit                       | Durchsetzung & Begründung                                                                                                                                            |
|:--------------------------------------|:----------------------------|:---------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Max. aktive Teilnehmer pro Gruppe** | **32**                      | Clientseitig erzwungen; schützt Bedienung und Event-Größe                                                                                                            |
| **Max. Ciphertext-Größe pro Event**   | **8 KiB (8.192 Bytes)**     | Server prüft dekodierte `payload`-Größe; 32-Personen-`exact`-Eintrag liegt bei ~2,8–3 KiB (1 Zahler) bzw. ~5,3–5,9 KiB (32 Zahler inkl. max. Beschreibung)           |
| **Max. Events pro Push-Request**      | **40 Events**               | Server lehnt größere Batches mit `400 Bad Request` ab; Client teilt Batches zusätzlich anhand des Byte-Budgets                                                       |
| **Max. HTTP-Request-Body**            | **128 KiB (131.072 Bytes)** | Server erzwingt Limit via `http.MaxBytesReader` (`413 Payload Too Large`)                                                                                            |
| **Client-Push-Byte-Budget**           | **96 KiB (98.304 Bytes)**   | Client begrenzt serialisierte Push-Request-Bodies (`POST /api/v1/groups` & `POST .../events`) deutlich unter 128 KiB (`32 KiB` Headroom)                            |
| **Max. Events pro Pull-Seite**        | **200 Events**              | Server-Pagination über `hasMore: true`                                                                                                                               |
| **Max. Einträge pro Gruppe**          | **5000**  | Kann über `FSPLIT_GROUP_MAX_EVENTS` konfiguriert werden. Wird das Limit bei `POST .../events` überschritten, antwortet der Server mit `409 Conflict` (`group_event_limit_reached`). Alle Events eines Batches werden abgelehnt.                                                                                                                      |

---

## 6. HTTP-API Spezifikation (`/api/v1`)

* **Format:** Alle JSON-Endpunkte erwarten und liefern `Content-Type: application/json; charset=utf-8`.
* **Same-Origin-only:** Die API ist ausschließlich für den vom selben Origin ausgelieferten Client bestimmt. Der Server
  setzt bewusst keine CORS-Header (`Access-Control-Allow-Origin`).
* **Security-Header:** Für ausgelieferte App-Antworten setzt der Server restriktive Sicherheits-Header, insbesondere
  eine `Content-Security-Policy` mit `connect-src 'self'` und `frame-ancestors 'none'`.

### 6.1 Authentifizierung & Anti-Enumeration

Alle Gruppen-Endpunkte erfordern den Header:

```http
Authorization: Bearer <accessToken>
```

* Fehlt der Header oder ist syntaktisch ungültig → `401 Unauthorized`.
* Existiert die `groupId` nicht, ist die Gruppe abgelaufen **oder** stimmt der `accessToken` nicht mit dem gespeicherten
  Hash überein → einheitlich `404 Not Found` (verhindert Rückschlüsse auf existierende Gruppen-IDs).

### 6.2 Einheitliches Fehlerformat

```json
{
  "error": {
    "code": "group_not_found",
    "message": "Group does not exist or has expired."
  }
}
```

### 6.3 Endpunkte

#### `POST /api/v1/groups` — Erstmalige Gruppenanlage

Wird ausschließlich von Clients im Zustand `local_pending` aufgerufen.

* **Request:**
  ```json
  {
    "groupId": "<22-zeichen-base64url>",
    "events": [
      { "eventId": "...", "v": 1, "iv": "...", "payload": "..." }
    ]
  }
  ```
  *(Mindestens 1 Event, maximal 40 Events; das erste Event ist das `group.init`-Event.)*
* **Verhalten:**
    * Legt die Gruppe atomar mit `access_token_hash`, `created_at = now`, `last_activity_at = now` und den initialen
      Events (`seq = 1..N`) an → **`201 Created`**.
    * **Idempotenz bei Retry nach Netzwerkabbruch:** Existiert `groupId` bereits, stimmt `access_token_hash` überein
      **und** stimmt `events[0].eventId` mit dem gespeicherten Event `seq = 1` überein, werden alle weiteren noch
      fehlenden Events des Batches idempotent ergänzt → **`200 OK`**.
    * Existiert `groupId` bereits mit anderem Token oder anderem Initial-Event → **`409 Conflict`**
      (`error.code = "group_conflict"`).
    * **Event-Limit pro Gruppe:** Überschreiten die neuen (nach Deduplizierung noch nicht gespeicherten) Events des
      Batches das konfigurierte Limit (`groupMaxEvents > 0`), wird die Anlage bzw. Ergänzung atomar abgebrochen
      (keine Teil-Annahme, keine halb angelegte Gruppe) → **`409 Conflict`**
      (`error.code = "group_event_limit_reached"`). Enthält ein idempotenter Retry ausschließlich bereits gespeicherte
      `eventId`s (`0` neue Events), bleibt die Antwort auch bei erreichtem Limit **`200 OK`**.
* **Response (`201 Created` / `200 OK`):**
  ```json
  {
    "groupId": "<22-zeichen-base64url>",
    "accepted": [
      { "eventId": "...", "seq": 1 }
    ],
    "lastSeq": 1
  }
  ```

#### `GET /api/v1/groups/{groupId}/events` — Events nachladen (Pull)

* **Query-Parameter:** `after` (Ganzzahl `>= 0`, Default `0`), `limit` (Ganzzahl `1..200`, Default `200`).
* **Verhalten:**
    * Setzt `last_activity_at` ausdrücklich **nicht** zurück (reiner Lesezugriff).
    * Lesezugriffe bleiben auch bei erreichtem Event-Limit uneingeschränkt möglich, bis der reguläre
      Inaktivitäts-Ablauf (TTL) greift.
    * Fehlt die Gruppe oder ist ihre Inaktivitäts-TTL überschritten → **`404 Not Found`**.
* **Response (`200 OK`):**
  ```json
  {
    "events": [
      { "seq": 1, "eventId": "...", "v": 1, "iv": "...", "payload": "..." }
    ],
    "lastSeq": 12,
    "hasMore": false,
    "limitReached": false
  }
  ```
    * **`limitReached`:** `true`, wenn ein Event-Limit konfiguriert ist (`groupMaxEvents > 0`) und
      `lastSeq >= groupMaxEvents`; andernfalls `false`.

#### `POST /api/v1/groups/{groupId}/events` — Events anhängen (Push)

* **Request:**
  ```json
  {
    "events": [
      { "eventId": "...", "v": 1, "iv": "...", "payload": "..." }
    ]
  }
  ```
  *(1..40 Events)*
* **Verhalten:**
    * **Zombie-Gruppen-Schutz & Anti-Enumeration:** Fehlt die Gruppe, ist ihre TTL abgelaufen oder stimmt das
      `accessToken` nicht, liefert der Server strikt **`404 Not Found`** und legt die Gruppe niemals implizit neu an.
      Diese Prüfung hat stets Vorrang vor der Event-Limit-Prüfung.
    * **Idempotenz:** Bereits gespeicherte `(groupId, eventId)` sowie doppelte `eventId`s innerhalb desselben Batches
      werden dedupliziert und mit ihrer bestehenden `seq` gemeldet. Neue Events erhalten fortlaufende `seq`.
    * **Event-Limit pro Gruppe:** Ist `groupMaxEvents > 0` und würde `lastSeq + neueEvents > groupMaxEvents`
      gelten, bricht der Server den gesamten Batch atomar ab (keine Teil-Annahme, `last_activity_at` unverändert) →
      **`409 Conflict`** (`error.code = "group_event_limit_reached"`). Enthält der Batch ausschließlich bereits
      gespeicherte `eventId`s (`0` neue Events), bleibt der Retry auch bei erreichtem Limit idempotent erfolgreich
      (**`200 OK`**).
    * **TTL-Reset:** Wurde mindestens ein neues Event gespeichert, wird `last_activity_at = now` aktualisiert.
* **Response (`200 OK`):**
  ```json
  {
    "accepted": [
      { "eventId": "...", "seq": 13 }
    ],
    "lastSeq": 13
  }
  ```

#### `GET /api/v1/meta` — Instanz-Metadaten & Betreiber-Ankündigung

* Kein `Authorization`-Header erforderlich.
* Response-Header: `Cache-Control: no-store` (verhindert HTTP-/Service-Worker-Caching veralteter Ankündigungen).
* **Response (`200 OK`):**
  ```json
  {
    "protocolVersion": 1,
    "announcement": {
      "id": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "text": "Wartung am **Sonntag 03:00 UTC**. Mehr unter [Status](https://status.example.org)."
    },
    "popularCurrencies": [
      "USD",
      "EUR",
      "GBP",
      "CHF",
      "JPY",
      "CAD",
      "AUD",
      "PLN",
      "CZK",
      "SEK",
      "NOK",
      "DKK"
    ],
    "legal": {
      "privacyUrl": null,
      "imprintUrl": null
    },
    "limits": {
      "groupTtlDays": 365,
      "groupMaxEvents": 5000
    }
  }
  ```
    * Ist keine Ankündigung konfiguriert, ist `"announcement": null`.
    * `id` ist der SHA-256-Hex-Hash des getrimmten `text`-Werts. Der Client speichert nur die zuletzt weggeklickte `id`;
      bei geänderter Nachricht erscheint das Banner automatisch wieder.
    * **Sichere Textformatierung (kein HTML):** Der Client parst den Text mit einem minimalen Token-Parser und
      unterstützt ausschließlich `**fett**`, `*kursiv*` und `[Label](url)` (strikte Schema-Whitelist: nur `https://` und
      `http://`; Links öffnen mit `rel="noopener noreferrer"`). Alle anderen Zeichen werden als reiner Text gerendert.
    * `popularCurrencies` ist immer ein nicht-leeres Array eindeutiger, großgeschriebener 3-stelliger ISO-4217-Codes
      in der vom Betreiber konfigurierten Reihenfolge (Default:
      `USD, EUR, GBP, CHF, JPY, CAD, AUD, PLN, CZK, SEK, NOK, DKK`).
      Der Client filtert die Liste gegen die vom Browser unterstützten ISO-4217-Codes, cached sie lokal in IndexedDB
      (`appState.popularCurrencies`) und nutzt den ersten gültigen Code als Vorauswahl für neue Gruppen.
    * **`legal`:** Immer als Objekt mit den Feldern `privacyUrl` und `imprintUrl` enthalten (`string | null`). Nicht
      konfigurierte Links werden als `null` serialisiert.
    * **`limits`:** Konfigurierte Instanz-Limits für den Betrieb:
        * `groupTtlDays`: Inaktivitäts-TTL in Tagen (`int`) oder `null`, falls deaktiviert (`FSPLIT_GROUP_TTL_DAYS=0`).
        * `groupMaxEvents`: Maximale Anzahl Events pro Gruppe (`int`) oder `null`, falls unbegrenzt
          (`FSPLIT_GROUP_MAX_EVENTS=0`).

#### `GET /healthz` — Healthcheck

* Prüft die Datenbank-Erreichbarkeit (`SELECT 1`) und liefert `200 OK` mit `{ "status": "ok" }` (bzw.
  `503 Service Unavailable`).

---

## 7. Server-Datenhaltung & Inaktivitäts-Bereinigung (TTL)

### 7.1 SQLite-Schema

```sql
CREATE TABLE IF NOT EXISTS groups (
    group_id          TEXT    PRIMARY KEY,
    access_token_hash BLOB    NOT NULL,
    last_seq          INTEGER NOT NULL DEFAULT 0,
    created_at        INTEGER NOT NULL, -- Unix-Timestamp (Sekunden UTC)
    last_activity_at  INTEGER NOT NULL  -- Unix-Timestamp (Sekunden UTC)
);

CREATE INDEX IF NOT EXISTS idx_groups_last_activity
    ON groups (last_activity_at);

CREATE TABLE IF NOT EXISTS events (
    group_id         TEXT    NOT NULL,
    seq              INTEGER NOT NULL,
    event_id         TEXT    NOT NULL,
    protocol_version INTEGER NOT NULL,
    iv               BLOB    NOT NULL, -- 12 rohe Bytes (AES-GCM-Nonce)
    payload          BLOB    NOT NULL, -- Roher AES-GCM-Ciphertext inkl. 16-Byte-Auth-Tag
    PRIMARY KEY (group_id, seq),
    UNIQUE (group_id, event_id),
    FOREIGN KEY (group_id) REFERENCES groups (group_id) ON DELETE CASCADE
);
```

* **Binäre Persistenz bei unverändertem Wire-Format:** `iv` und `payload` werden direkt als rohe Bytes (`BLOB`)
  gespeichert (rund 25 % weniger Speicherbedarf gegenüber Base64URL). Die HTTP-Schicht dekodiert eingehende
  Base64URL-Werte strikt vor der Übergabe an den `Store` und kodiert sie bei `GET .../events` wieder mit
  `base64.RawURLEncoding`.

### 7.2 PostgreSQL-Schema & Zugriffsverhalten

```sql
CREATE TABLE IF NOT EXISTS groups (
    last_seq          BIGINT           NOT NULL DEFAULT 0,
    created_at        BIGINT           NOT NULL, -- Unix-Timestamp (Sekunden UTC)
    last_activity_at  BIGINT           NOT NULL, -- Unix-Timestamp (Sekunden UTC)
    group_id          TEXT COLLATE "C" PRIMARY KEY,
    access_token_hash BYTEA            NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_groups_last_activity
    ON groups (last_activity_at);

CREATE TABLE IF NOT EXISTS events (
    seq              BIGINT           NOT NULL,
    protocol_version SMALLINT         NOT NULL,
    group_id         TEXT COLLATE "C" NOT NULL,
    event_id         TEXT COLLATE "C" NOT NULL,
    iv               BYTEA            NOT NULL, -- 12 rohe Bytes (AES-GCM-Nonce)
    payload          BYTEA            NOT NULL, -- Roher AES-GCM-Ciphertext inkl. 16-Byte-Auth-Tag
    PRIMARY KEY (group_id, seq),
    UNIQUE (group_id, event_id) INCLUDE (seq),
    FOREIGN KEY (group_id) REFERENCES groups (group_id) ON DELETE CASCADE
);

ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL;
```

* **Schema-Initialisierung:** Idempotentes `CREATE TABLE IF NOT EXISTS` sowie `ALTER TABLE ... SET STORAGE EXTERNAL`
  beim Serverstart (kein separates Migrations-Framework).
* **Schema- & Speicher-Härtung:**
    * **Binäre Event-Spalten (`BYTEA`) & `STORAGE EXTERNAL`:** `iv` und `payload` werden als rohe Bytes gespeichert.
      `ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL` schaltet erfolglose TOAST-Kompressionsversuche
      auf unkomprimierbarem AES-GCM-Ciphertext ab, behält aber die Auslagerung großer Payloads in TOAST bei.
    * **Deterministische Byte-Sortierung (`COLLATE "C"`):** `group_id` (Base64URL) und `event_id` (UUIDv4) nutzen
      `COLLATE "C"` – schneller B-Tree-Vergleich ohne Locale-Overhead und immun gegen OS-/glibc-Collation-Upgrades.
    * **Covering Index für Idempotenz:** `UNIQUE (group_id, event_id) INCLUDE (seq)` erlaubt Index-Only-Scans beim
      Nachschlagen bereits vorhandener `event_id`s im Schreibpfad.
    * **Spalten-Alignment & kompakte Typen:** Fixe 8-Byte-`BIGINT`-Spalten (und `protocol_version SMALLINT`) stehen vor
      variablen `TEXT`/`BYTEA`-Spalten, um Alignment-Padding-Lücken im PostgreSQL-Tupel-Layout zu vermeiden.
* **Concurrency & Performance-Leitplanken (`pgxpool`):**
    * Direkter Einsatz von `pgxpool` (Binärprotokoll, Statement-Caching, Pooling; ohne `database/sql`-Wrapper).
    * **Zeilensperre pro Gruppe:** Schreibvorgänge sperren die betroffene Gruppenzeile per `SELECT ... FOR UPDATE`, um
      parallele Replicas ohne `seq`-Kollisionen zu serialisieren.
    * **Race-freies `CreateGroup`:** Parallele Erst-Anlagen derselben `group_id` werden über
      `INSERT INTO groups (...) VALUES (...) ON CONFLICT (group_id) DO NOTHING` (bei 0 eingefügten Zeilen gefolgt vom
      Nachlesen per `FOR UPDATE`) konfliktfrei in den idempotenten Retry (`200 OK`) bzw. `ErrGroupConflict` (`409`)
      überführt.
    * **Batch-Schreiben statt `2N` Round-Trips:** Bereits vorhandene `event_id`s eines Batches werden in **einem** Query
      (`event_id = ANY($2)`) geladen; neue Events werden im Speicher dedupliziert (inkl. doppelter `event_id`s innerhalb
      desselben Batches), durchnummeriert und in **einem** Bulk-`INSERT`
      (`SELECT ... FROM UNNEST($2::bigint[], $3::text[], $4::smallint[], $5::bytea[], $6::bytea[])`) geschrieben.
    * **Konsistentes `ListEvents` in 1 Round-Trip:** Eine einzelne Query (CTE + `LEFT JOIN LATERAL`) liest
      Gruppen-Metadaten und bis zu `limit + 1` Events aus demselben MVCC-Snapshot ohne Transaktions-Overhead; der
      Token-Hash-Vergleich erfolgt weiterhin in konstanter Zeit (`crypto/subtle.ConstantTimeCompare`) in Go.

### 7.3 Inaktivitäts-Ablauf (TTL)

* `last_activity_at` wird ausschließlich bei **Schreibzugriffen** (Gruppenanlage und Speicherung mindestens eines neuen
  Events) aktualisiert – niemals bei reinen Lesezugriffen (`GET`).
* Bei jedem Zugriff auf eine Gruppe prüft der Server zusätzlich zur Hintergrund-Bereinigung direkt, ob
  `now - last_activity_at > ttl` (sofern `ttl > 0`). Falls ja, wird die Gruppe sofort als abgelaufen (`404 Not Found`)
  behandelt.
* Ein periodischer Cleanup-Worker (beim Start sowie stündlich) löscht abgelaufene Gruppen endgültig aus `groups` (inkl.
  Kaskadenlöschung der zugehörigen `events`). Das Löschstatement ist idempotent und damit auch bei mehreren horizontal
  skalierten Instanzen sicher ausführbar.

### 7.4 Event-Limit pro Gruppe

* Das konfigurierte Limit (`FSPLIT_GROUP_MAX_EVENTS`, Standard `5000`, `0` = unbegrenzt) wird ohne zusätzliche
  Schema-Spalten direkt über `groups.last_seq` durchgesetzt, da Events ausschließlich append-only mit fortlaufenden
  Sequenznummern (`1..last_seq`) gespeichert werden.
* **Atomare Prüfung in der Schreib-Transaktion (SQLite & PostgreSQL):** Sowohl `CreateGroup` als auch `AppendEvents`
  ermitteln nach Deduplizierung bereits vorhandener `(group_id, event_id)`-Einträge sowie doppelter `event_id`s
  innerhalb desselben Batches die Anzahl wirklich neuer Events (`newCount`):
    * Bei `newCount == 0` ist die Operation stets idempotent erfolgreich (`200 OK`), auch wenn die Gruppe das Limit
      bereits erreicht oder (nach nachträglicher Konfigurationssenkung) überschritten hat.
    * Bei `newCount > 0` und `groupMaxEvents > 0 && currentLastSeq + newCount > groupMaxEvents` wird die
      Transaktion ohne Teil-Speicherung abgebrochen (`ErrGroupEventLimitReached` → `409 group_event_limit_reached`);
      `last_activity_at` bleibt unverändert.
* **Read-Only & Zusammenspiel mit TTL:** Nach Erreichen des Limits liefert `ListEvents` `limitReached = true`
  (`groupMaxEvents > 0 && lastSeq >= groupMaxEvents`). Lesezugriffe bleiben uneingeschränkt möglich; da keine
  neuen Schreibvorgänge mehr stattfinden, greift anschließend regulär der bestehende Inaktivitäts-Ablauf (Abschnitt
  7.3).

---

## 8. Client-Speicher, Sync-Ablauf & Link-Transfer

### 8.1 Gruppen-Lebenszyklus & Sync-Engine

Die vier Zustände aus `docs/architecture.md` werden clientseitig wie folgt gesteuert:

1. **`local_pending`:** Offline neu angelegte Gruppe. Beim Sync sendet der Client den ersten Outbox-Batch (max. 40
   Events und max. 96 KiB serialisierter UTF-8-JSON-Body; mindestens 1 Event) an `POST /api/v1/groups`. Bei
   `201`/`200` wechselt der Zustand auf `active`; weitere Outbox-Batches folgen über
   `POST /api/v1/groups/{groupId}/events`. Antwortet `POST /api/v1/groups` mit `409 Conflict`
   (`group_conflict` oder `group_event_limit_reached`), bleibt die Gruppe unverändert im Zustand `local_pending` und
   die lokale Outbox bleibt vollständig erhalten.
2. **`active`:** Synchronisationszyklus pro Trigger (Öffnen, Sichtbarkeitswechsel/`visibilitychange`, nach eigener
   Eingabe, manueller Refresh):
    * **Schritt 1 (Pull):** `GET .../events?after=lastSyncedSeq` in einer Schleife bis `hasMore === false`.
      Jedes empfangene Event wird **vor dem Persistieren** im lokalen `events`-Store mit `encKey` und AAD
      (`fsplit:v1|<groupId>|<eventId>`) authentifiziert, entschlüsselt und als gültiges JSON validiert.
      Nicht entschlüsselbare oder syntaktisch beschädigte Events werden **nicht** in `events` gespeichert, sondern
      übersprungen und für einen nicht-blockierenden UI-Warnhinweis gezählt. `lastSyncedSeq` wird dennoch über alle vom
      Server gelieferten Sequenznummern (inkl. übersprungener Events) fortgeschrieben, sodass nachfolgende Sync-Zyklen
      nicht in einer Endlosschleife hängen bleiben.
      Meldet die abschließende Pull-Seite `limitReached === true`, überführt der Client die Gruppe nach dem Persistieren
      aller bestätigten Events atomar in **`expired`** (inkl. Löschen noch vorhandener lokaler Outbox-Events und
      Abgleich der gecachten Gruppen-Metadaten) und führt keinen Push-Versuch (Schritt 2) mehr aus.
    * **Schritt 2 (Push):** Vorhandene Outbox-Events in Batches zu max. 40 Events und max. 96 KiB serialisiertem
      UTF-8-JSON-Body (mindestens 1 Event) an `POST .../events` senden; bestätigte Events aus der Outbox ins lokale
      Event-Log übernehmen.
      Antwortet `POST .../events` mit `409 Conflict` (`error.code = "group_event_limit_reached"`), führt der Client
      einen Best-Effort-Abschluss-Pull ab dem aktuellen `lastSyncedSeq` aus (um noch ausstehende bestätigte
      Server-Events nachzuziehen), löscht anschließend atomar alle verbliebenen Outbox-Events, setzt den Status auf
      **`expired`** und gleicht die gecachten Gruppen-Metadaten an den bestätigten Endstand an.
    * **Schritt 3 (Nach-Pull):** Hat sich `lastSeq` beim Push über die eigene erwartete Sequenz hinaus erhöht (parallele
      Schreibvorgänge anderer Geräte), erfolgt ein abschließender Pull (mit derselben Vorab-Validierung wie in Schritt 1).
      Meldet dieser Nach-Pull `limitReached === true`, überführt der Client die Gruppe nach dem Persistieren ebenfalls
      atomar in **`expired`** (inkl. Outbox-Bereinigung und Metadaten-Abgleich).
    * **413-Fallback bei Push-Requests:** *(unverändert)*
    * **Defensives Laden (`decryptConfirmed` / Projektion):** *(unverändert)*
    * Liefert einer der Aufrufe `404 Not Found` und wurde die Gruppe mindestens einmal erfolgreich synchronisiert
      (`lastSyncedSeq > 0`), wechselt sie atomar in **`expired`** und löscht gleichzeitig alle verbliebenen lokalen
      Outbox-Events (inkl. Abgleich der gecachten Gruppen-Metadaten an den bestätigten Stand), damit ungesendete
      Offline-Änderungen die lokal lesbaren Salden nicht dauerhaft verfälschen (keine weiteren Sync-Versuche, keine
      Bearbeitung mehr, lokal dauerhaft lesbar).
    * Liefert ein Sync-Versuch bei `status === "active"` und `lastSyncedSeq === 0` ein `404 Not Found` … *(unverändert)*
    * Bei Netzwerkfehlern, Timeouts oder `5xx` bleibt der Zustand unverändert und die Outbox vollständig erhalten.
3. **`expired`:** Nur-Lesen-Zustand; rein lokale Anzeige aus IndexedDB ohne Netzwerkzugriffe.
4. **`not_found` / Erstaufruf:** Ein erstmals geöffneter Link liefert bei `GET .../events?after=0` ein `404 Not Found`.
   Die Gruppe wird nicht dauerhaft als aktiv gespeichert; der Nutzer erhält einen Hinweis inkl. erneuter Prüfoption.
   Liefert der Erstaufruf Events, gilt dieselbe Vorab-Validierung wie beim Pull: Lässt sich ein gültiges `group.init`
   entschlüsseln, wird die Gruppe unter Überspringen einzelner beschädigter Folge-Events geöffnet (inkl. Warnhinweis und
   vollständig fortgeschriebenem `lastSyncedSeq`) – bei `limitReached === true` auf der letzten Seite direkt im Zustand
   **`expired`**, andernfalls als `active`. Lässt sich kein gültiges `group.init` entschlüsseln, wird der Erstaufruf
   als `corrupted` abgewiesen und nicht lokal persistiert.

* **Modulgrenze der `SyncEngine`:** Die `SyncEngine` orchestriert den Synchronisations-Lifecycle und bleibt die gemeinsame Fassade für lokale Gruppen, Projektion und Serverabgleich. Weitere Aufteilung erfolgt nur bei einem klaren, unabhängig nutzbaren Verantwortungsbereich.


#### Schnittstellen-Vertrag zur UI-Schicht

Entsprechend der strikten Trennung zwischen UI-Schicht und frameworkfreier Kernlogik (Abschnitt 1.2) gelten für Speicher
und Sync-Engine zwei feste Garantien:

* **Kein globales Event-/Subscription-System:** `storage` und `SyncEngine` sind rein aufrufbasiert und halten keine
  UI-Listener. Ansichten lesen ihren darzustellenden Zustand nach eigenen Schreibaktionen oder Sync-Durchläufen gezielt
  lokal aus IndexedDB neu ein.
* **Serialisierung pro Gruppe:** Parallele Sync-Trigger für dieselbe `groupId` (z. B. schnelles Löschen mit direktem
  Undo oder Überlappung mit `visibilitychange`) werden innerhalb der `SyncEngine` zuverlässig serialisiert.

Die konkrete Steuerung des Sync-Lifecycles in den Ansichten, Sheets und bei Routenwechseln ist verbindlich in
`docs/ui.md` (Abschnitt 6.6) festgelegt.

### 8.2 IndexedDB-Struktur (`fsplit_db`, Version 1)

* **`groups`** (Key: `groupId`):
  `{ groupId, secret, status, lastSyncedSeq, cachedName, cachedCurrency, lastOpenedAt, selfParticipantId? }`
  *(Die rein lokale Zuordnung `selfParticipantId` wird bei lokaler Gruppenanlage direkt gesetzt und beim
  Link-Export/-Import
  optional übernommen; fehlt sie – z. B. bei per Link geöffneten Gruppen – oder ist der Teilnehmer nicht mehr aktiv,
  wird sie beim Öffnen einer aktiven Gruppe über den Identitäts-Dialog ergänzt.)*
* **`events`** (Key: `[groupId, seq]`): Ausschließlich vorab erfolgreich entschlüsselte und validierte bestätigte
  Event-Envelopes (`groupId`, `seq`, `eventId`, `v`, `iv`, `payload`). Durch übersprungene beschädigte Server-Events
  können bewusste Lücken in den gespeicherten `seq`-Werten entstehen; `groups.lastSyncedSeq` spiegelt dennoch den
  vollständig verarbeiteten Server-Fortschritt (inkl. übersprungener Events) wider. Es existiert bewusst kein
  Quarantäne-Store.
* **`outbox`** (Key: `[groupId, localOrder]`): Noch nicht synchronisierte lokale Events (`groupId`, `localOrder`,
  `eventId`, `v`, `iv`, `payload`)
* **`projections`** (Key: `groupId`): Unverschlüsselter, abgeleiteter Projektionscache auf Basis bestätigter
  Server-Events:
  `{ groupId, projectionVersion, projectedSeq, nextOrderIndex, initialized, name, currencyCode, minorUnitDigits, createdAt, participants, entries }`
    * **Zweck & Abgrenzung:** Beschleunigt Kaltstarts und laufende Interaktionen in großen Gruppen, indem beim Laden
      nur bestätigte Delta-Events mit `seq > projectedSeq` sowie die lokale `outbox` entschlüsselt und angewendet
      werden müssen. Abgeleitete Kennzahlen (Gesamtausgaben, Salden, Ausgleichsvorschläge) werden nicht persistiert,
      sondern nach dem Aufsetzen der `outbox` deterministisch neu berechnet.
    * **Strikt ohne Outbox-Daten:** Unbestätigte Events aus `outbox` werden niemals in `projections` gespeichert; sie
      werden beim Laden ausschließlich im Arbeitsspeicher auf die bestätigte Basisprojektion aufgesetzt.
    * **Selbstheilung & Source of Truth:** `events` bleibt die alleinige lokale Datenquelle. Fehlt ein Snapshot,
      weicht `projectionVersion` von der aktuellen Reducer-Version ab oder liegt eine Inkonsistenz vor (z. B.
      `projectedSeq > groups.lastSyncedSeq`), baut der Client die Projektion automatisch vollständig aus `events` neu
      auf.
    * **Sicherheitsmodell & Lebenszyklus:** Da `groups.secret` lokal ohnehin im Klartext in derselben IndexedDB liegt,
      ändert die unverschlüsselte Ablage lokal abgeleiteter Projektionsdaten das lokale Bedrohungsmodell nicht; der
      Server bleibt unverändert Zero-Knowledge. Beim Entfernen einer Gruppe wird der zugehörige Eintrag in `projections`
      atomar mitgelöscht.
* **`appState`** (Key: `key`): Lokale App-Einstellungen (`locale`, `dismissedAnnouncementId`, `popularCurrencies`)
    * Key **`popularCurrencies`**: JSON-serialisiertes String-Array der zuletzt über `GET /api/v1/meta` empfangenen
      ISO-4217-Codes (z. B. `["CHF","EUR","USD"]`). Wird beim App-Start geladen und bei erfolgreichem Meta-Fetch
      aktualisiert; bei Offline/Fehler bleibt der zuletzt gespeicherte Wert erhalten.

### 8.3 Einmaliger Link-Export/-Import (Gerätewechsel)

Für den Transfer der lokalen Gruppenliste auf ein anderes Gerät definiert der Client ein schlankes, versioniertes
JSON-Format (Export als Datei oder Zwischenablage):

```json
{
  "format": "fsplit-links",
  "version": 1,
  "origin": "[https://split.example.org](https://split.example.org)",
  "exportedAt": "2026-08-10T12:00:00Z",
  "groups": [
    {
      "name": "Urlaub Italien 2026",
      "v": 1,
      "secret": "<43-zeichen-base64url-secret>",
      "selfParticipantId": "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
    }
  ]
}
```

* **Instanzbindung (`origin`):** Der Origin der Instanz (`window.location.origin`, ohne Pfad oder abschließenden Slash)
  steht einmalig auf oberster Ebene.
* **Optionale Identität (`selfParticipantId`):** Ist lokal für eine Gruppe eine `selfParticipantId` gesetzt, wird sie im
  jeweiligen Gruppeneintrag mitexportiert (andernfalls entfällt das Feld).
* **Strikte Validierung beim Import:**

1. Der Client prüft Schema und Version (`format === "fsplit-links"`, `version === 1`, gültiges `groups`-Array) sowie
   jeden Eintrag (`v === 1`, syntaktisch gültiges 43-Zeichen-Base64URL-`secret` sowie – falls vorhanden – ein
   nicht-leerer `selfParticipantId`-String mit maximal 128 Zeichen). Korrupte Dateien werden vollständig abgelehnt.
2. Der Client prüft `origin === window.location.origin`. Weicht der Origin ab, wird der gesamte Import mit einer klaren
   Fehlermeldung abgelehnt.
3. Für jeden gültigen Eintrag wird die `groupId` abgeleitet; bereits lokal vorhandene Gruppen werden unverändert
   übersprungen, neue Gruppen (inkl. optionaler `selfParticipantId`) lokal bewusst mit `status: "active"` und
   `lastSyncedSeq: 0` ergänzt (da der Importer kein `group.init`-Event besitzt) und anschließend regulär synchronisiert.
   Ist eine importierte Gruppe zu diesem Zeitpunkt auf dem Server noch nicht vorhanden (z. B. weil das Erstgerät noch im
   Zustand `local_pending` offline ist), bleibt sie bei `404 Not Found` gemäß Abschnitt 8.1 retrybar im Zustand
   `active`. Gehört die übernommene `selfParticipantId` nach dem erfolgreichen Sync weiterhin zu einem aktiven
   Teilnehmer, entfällt auf dem neuen Gerät der „Wer bist du?“-Dialog; fehlt sie oder wurde der Teilnehmer
   zwischenzeitlich gelöscht, greift der Dialog regulär als Fallback.

---

## 9. Server-Konfiguration (Umgebungsvariablen)

Alle Konfigurationswerte werden über Umgebungsvariablen gesteuert.

| Variable                        | Standardwert                                      | Beschreibung                                                                                                     |
|:--------------------------------|:--------------------------------------------------|:-----------------------------------------------------------------------------------------------------------------|
| `FSPLIT_LISTEN_ADDR`            | `:8080`                                           | Bind-Adresse und Port des HTTP-Servers                                                                           |
| `FSPLIT_SQLITE_PATH`            | `./data/fsplit.db`                                | Pfad zur SQLite-Datenbankdatei (Verzeichnis wird bei Bedarf angelegt); schließt `FSPLIT_POSTGRES_*` aus          |
| `FSPLIT_POSTGRES_DSN`           | *(leer)*                                          | PostgreSQL-URI oder libpq-Keyword/Value-DSN (`pgxpool.ParseConfig`); schließt `FSPLIT_SQLITE_PATH` aus           |
| `FSPLIT_POSTGRES_PASSWORD`      | *(leer)*                                          | Optionales PostgreSQL-Passwort (setzt `ConnConfig.Password`); schließt `*_PASSWORD_FILE` und Passwort im DSN aus |
| `FSPLIT_POSTGRES_PASSWORD_FILE` | *(leer)*                                          | Pfad zur Passwort-Datei für PostgreSQL; schließt `*_PASSWORD` und Passwort im DSN aus                            |
| `FSPLIT_GROUP_TTL_DAYS`         | `365`                                             | Tage ohne Schreibaktivität bis zur automatischen Gruppenlöschung (`0` = deaktiviert)                             |
| `FSPLIT_ANNOUNCEMENT`           | *(leer)*                                          | Optionaler Text für das Betreiber-Banner (unterstützt sichere Basis-Formatierung)                                |
| `FSPLIT_POPULAR_CURRENCIES`     | `USD,EUR,GBP,CHF,JPY,CAD,AUD,PLN,CZK,SEK,NOK,DKK` | Kommagetrennte Liste 3-stelliger ISO-4217-Codes.                                                                 |
| `FSPLIT_LOG_LEVEL`              | `info`                                            | Log-Level (`debug`, `info`, `warn`, `error`); sensible Header/Fragmente/Secrets werden niemals geloggt           |
| `FSPLIT_LOG_FORMAT`             | `text`                                            | Log-Ausgabeformat (`text` oder `json`, case-insensitive)                                                         |
| `FSPLIT_PRIVACY_URL`            | *(leer / deaktiviert)*                            | Optionale externe URL zur Datenschutzerklärung des Instanz-Betreibers.                                           |
| `FSPLIT_IMPRINT_URL`            | *(leer / deaktiviert)*                            | Optionale externe URL zum Impressum bzw. rechtlichen Hinweis des Instanz-Betreibers.                             |

**Validierungs- & Secret-Regeln für die Datenbank-Konfiguration (Fail-Fast beim Start):**

* **Standard:** Ist weder `FSPLIT_SQLITE_PATH` noch eine `FSPLIT_POSTGRES_*`-Variable gesetzt, startet das Backend mit
  SQLite unter `./data/fsplit.db`.
* **Gegenseitiger Ausschluss:** Sind `FSPLIT_SQLITE_PATH` **und** mindestens eine `FSPLIT_POSTGRES_*`-Variable gesetzt,
  bricht der Start mit einem Fehler ab (Prüfung erfolgt *vor* Anwendung des SQLite-Defaults).
* **Passwort-Konsistenz:**
    * `FSPLIT_POSTGRES_PASSWORD` und `FSPLIT_POSTGRES_PASSWORD_FILE` erfordern ein gesetztes `FSPLIT_POSTGRES_DSN` und
      schließen sich gegenseitig aus.
    * Enthält `FSPLIT_POSTGRES_DSN` bereits ein Passwort (URI-Userinfo oder libpq-Schlüssel `password=`), ist die
      zusätzliche Angabe von `FSPLIT_POSTGRES_PASSWORD` oder `FSPLIT_POSTGRES_PASSWORD_FILE` ein Startfehler (kein
      stilles Überschreiben). Die Prüfung erfolgt direkt auf dem DSN-String, damit unabhängige `PG*`-Variablen der
      Umgebung (z. B. `PGPASSWORD`) keinen Fehlalarm auslösen.
* **Datei-Einleseregel (`*_PASSWORD_FILE`):** Beim Lesen werden ausschließlich abschließende Zeilenumbrüche (`\r\n`/
  `\n`) entfernt (keine Leerzeichen trimmen). Eine nicht lesbare oder danach leere Datei führt zum Startfehler.
  Das Passwort wird im Code direkt in `pgxpool.Config.ConnConfig.Password` gesetzt (kein URL-Escaping nötig).

**Validierungsregeln (`FSPLIT_PRIVACY_URL`, `FSPLIT_IMPRINT_URL`):**

* Führender und nachfolgender Whitespace wird entfernt; ein leerer Wert deaktiviert den jeweiligen Link (`null` in
  `/api/v1/meta`).
* Nicht-leere Werte müssen eine gültige absolute URL mit Schema `http` oder `https`, nicht-leerem Host, ohne
  eingebetteten Whitespace oder Steuerzeichen und mit maximal 2048 Zeichen sein. Ungültige Werte brechen den Serverstart
  sofort mit einer Fehlermeldung ab (*Fail-Fast*).
* Für öffentliche Instanzen wird empfohlen, Datenschutz- und Impressumsseiten auf einer separaten Domain oder Subdomain
  (z. B. `https://legal.example.com/...`) zu hosten, damit sie außerhalb des PWA-Service-Worker-Scopes liegen.

## 10. Backend-Logging & Datensparsamkeit

Das Backend schreibt strukturierte Logs über Go `log/slog` ausschließlich auf `stdout` (Container-/systemd-kompatibel,
kein eigenes Dateilogging). Go-interne Servermeldungen (`http.Server.ErrorLog`) werden auf Level `WARN` über denselben
`slog`-Handler geleitet; Konfigurationsfehler beim Start berücksichtigen nach Möglichkeit bereits `FSPLIT_LOG_FORMAT`.

### 10.1 Stilles Standardverhalten (Proxy-First)

Auf dem Standard-Level `info` schreibt das Backend **keine einzelnen HTTP-Access-Logs**. Verbindungs- und IP-bezogene
Zugriffslogs gehören bei Bedarf in den vorgeschalteten Reverse Proxy. Einzelne HTTP-Requests werden vom Backend erst ab
`debug` protokolliert.

### 10.2 Zuordnung zu den Log-Leveln

| Level       | Zweck                                           | Verbindliche Einträge                                                                                                                                                                                                                                                                                                                                                             |
|:------------|:------------------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **`ERROR`** | Betriebs- oder Programmfehler (Handlungsbedarf) | Start-/Konfigurations-/Shutdown- und DB-Fehler, unerwartete `5xx`-Store- oder JSON-Marshaling-Fehler, fehlgeschlagene `/healthz`-DB-Pings (`503`), abgefangene Handler-Panics (Recovery-Middleware liefert `500`-JSON), Cleanup-Worker-Fehler                                                                                                                                     |
| **`WARN`**  | Ungewöhnliches Verhalten, Missbrauch, Engpass   | Auffällige API-Clientfehler (`400`, `401`, `409`, `413`, `415` auf `/api/*` – ausdrücklich **nicht** `404`), langsame Requests (`duration >= 1s`, z. B. SQLite-Lock-Konkurrenz) sowie interne `http.Server.ErrorLog`-Meldungen                                                                                                                                                    |
| **`INFO`**  | Lebenszyklus & periodische Bereinigung          | Server-Start (inkl. nicht-sensibler Konfigurationsübersicht inkl. `logFormat`), regulärer Shutdown, Hinweis bei deaktivierter TTL (`TTL=0`) sowie erfolgreiche Cleanup-Durchläufe mit `deleted > 0` (inkl. `durationMs`)                                                                                                                                                          |
| **`DEBUG`** | Entwicklung & Fehlersuche                       | Ein kompakter Eintrag pro HTTP-Request (`/api/*`, `/healthz`, SPA/Assets) mit `method`, `route`, `status`, `bytes`, `durationMs` (und optional `group`-Tag); Sync-Eckdaten in Gruppen-Handlern (`created`, `incoming`, `accepted`, `after`, `returned`, `lastSeq`, `hasMore`) sowie konkrete `4xx`-Ablehnungsgründe; Cleanup-Durchläufe auch bei `deleted = 0` inkl. `durationMs` |

### 10.3 Sicherheit, Datenschutz & Anti-Enumeration

* **Strikte Ausschlussliste (auf keinem Level):** `Authorization`-Header, `accessToken`, `access_token_hash`,
  Request-/Response-Bodies, `payload`, `iv`, `eventId`, rohe `groupId`, pauschale Header-/Query-Dumps, Client-IPs
  (`RemoteAddr`, `X-Forwarded-For`, `X-Real-IP`), `User-Agent`, `Referer`, `Origin`, der Klartext von
  `FSPLIT_ANNOUNCEMENT` (beim Start weiterhin nur `announcementConfigured=true|false`) sowie roher `FSPLIT_POSTGRES_DSN`
  (auch nicht in ungefilterten Parse-Fehlermeldungen), `FSPLIT_POSTGRES_PASSWORD` und Pfad/Inhalt von
  `FSPLIT_POSTGRES_PASSWORD_FILE`.
* **Route-Pattern statt Rohpfad:** HTTP-Logs protokollieren ausschließlich das von `net/http` gematchte Route-Pattern
  (`r.Pattern`, z. B. `GET /api/v1/groups/{groupId}/events` oder `/api/`). Ist kein Pattern gematcht, wird ein fester
  Platzhalter (`<unmatched>`) statt `r.URL.Path` geloggt, sodass auch bei fehlerhaften Requests keine Pfadsegmente
  leaken.
* **Ephemeres Gruppen-Tag per Prozess-HMAC (nur `DEBUG`):** Beim Serverstart erzeugt das Backend einmalig einen
  zufälligen 32-Byte-Schlüssel im Arbeitsspeicher (`crypto/rand`, niemals persistiert oder geloggt). Für
  Gruppen-Requests
  wird daraus ausschließlich auf `DEBUG` ein kurzes Korrelations-Tag berechnet – die ersten **8 Hex-Zeichen** (32 Bit)
  von `HMAC-SHA256(processKey, groupId)` im Feld `groupTag`. Auf `INFO`, `WARN` und `ERROR` wird dieses Tag niemals
  geloggt. So bleiben zusammengehörige Sync-Vorgänge in Dev-Sessions verfolgbar, ohne Rückrechenbarkeit auf `groupId`,
  ohne Abgleichbarkeit mit der Datenbank und mit automatischer Rotation bei jedem Neustart (bei horizontaler Skalierung
  pro Instanz eigenständig).
* **`404 Not Found` bleibt unterhalb von `WARN`:** Da `404` im Anti-Enumeration- und TTL-Design ein regulärer
  Alltagsfall
  ist (abgelaufene Gruppe, Tippfehler, Offline-Ersteller), löst `404` kein `WARN` aus, sondern erscheint erst auf
  `DEBUG`.