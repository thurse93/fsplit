import type { Messages } from './en';

export const de: Messages = {
  'app.name': 'fsplit',
  'app.loading': 'Wird geladen…',
  'app.storageErrorTitle': 'Lokaler Speicher nicht verfügbar',
  'app.storageErrorBody':
    'fsplit konnte die lokale Browser-Datenbank (IndexedDB) nicht öffnen. Bitte prüfe den Privatmodus oder die Speicherberechtigungen und lade neu.',

  'common.back': 'Zurück',
  'common.close': 'Schließen',
  'common.retry': 'Erneut prüfen',
  'common.backToOverview': 'Zur Übersicht',
  'common.settings': 'Einstellungen',

  'home.settingsAriaLabel': 'App-Einstellungen öffnen',
  'home.placeholderTitle': 'Deine Gruppen',
  'home.placeholderBody':
    'App-Shell und i18n-Grundgerüst sind bereit. Gruppenübersicht und das Erstellen neuer Gruppen folgen im nächsten Schritt.',

  'group.backAriaLabel': 'Zurück zur Gruppenübersicht',
  'group.placeholderBody':
    'Gruppenlink wurde geprüft und lokal geladen. Ausgaben, Salden und Einstellungen folgen im nächsten Schritt.',
  'group.statusLocalPending': 'Nur lokal',
  'group.statusActive': 'Synchronisiert',
  'group.statusExpired': 'Abgelaufen · Nur Lesen',

  'settings.title': 'App-Einstellungen',
  'settings.languageSection': 'Sprache',
  'settings.languageHint': 'Die Änderung wirkt sofort und wird auf diesem Gerät gespeichert.',
  'settings.languageAriaGroup': 'Oberflächensprache wählen',

  'linkStatus.loadingTitle': 'Gruppe wird geöffnet…',
  'linkStatus.loadingBody': 'Verschlüsselte Gruppendaten werden vom Server abgerufen.',
  'linkStatus.notFoundTitle': 'Gruppe nicht gefunden',
  'linkStatus.notFoundBody': 'Diese Gruppe existiert nicht auf dem Server. Mögliche Ursachen:',
  'linkStatus.notFoundReasonInvalid': 'Der Link ist unvollständig oder fehlerhaft.',
  'linkStatus.notFoundReasonExpired': 'Die Gruppe ist nach längerer Inaktivität abgelaufen.',
  'linkStatus.notFoundReasonOfflineCreator':
    'Der Ersteller der Gruppe war nach dem Anlegen noch nicht online.',
  'linkStatus.offlineTitle': 'Keine Verbindung',
  'linkStatus.offlineBody':
    'Gruppe kann derzeit nicht geladen werden, da der Server nicht erreichbar ist.',
  'linkStatus.invalidTitle': 'Ungültiger Gruppenlink',
  'linkStatus.invalidBody':
    'Dieser Link ist fehlerhaft oder unvollständig. Bitte lass dir den vollständigen Gruppenlink erneut schicken.',
  'linkStatus.unsupportedVersionTitle': 'Nicht unterstützte Link-Version',
  'linkStatus.unsupportedVersionBody':
    'Dieser Link nutzt Protokollversion v{{version}} und wird von dieser App-Version nicht unterstützt – bitte App aktualisieren.',
  'linkStatus.corruptedTitle': 'Gruppe nicht entschlüsselbar',
  'linkStatus.corruptedBody':
    'Die verschlüsselten Gruppendaten konnten mit diesem Link-Schlüssel nicht verifiziert werden.',
};
