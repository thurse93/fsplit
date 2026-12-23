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
  'common.copied': 'Kopiert',

  'home.settingsAriaLabel': 'App-Einstellungen öffnen',
  'home.groupsHeading': 'Deine Gruppen',
  'home.newGroupFab': 'Neue Gruppe',
  'home.emptyTitle': 'Noch keine Gruppen',
  'home.emptyBody': 'Ausgaben teilen ohne Account – der Gruppenlink ist dein Schlüssel.',
  'home.emptyCreateButton': 'Neue Gruppe erstellen',
  'home.emptyImportButton': 'Gruppen von anderem Gerät importieren',
  'home.unnamedGroup': 'Unbenannte Gruppe',
  'home.statusLocalOnly': 'Nur lokal',
  'home.statusLocalPendingCount': 'Nur lokal · {{count}} ausstehend',
  'home.statusPendingCount': '{{count}} ausstehend',
  'home.statusExpired': 'Abgelaufen · Nur Lesen',

  'newGroup.title': 'Neue Gruppe',
  'newGroup.nameLabel': 'Gruppenname',
  'newGroup.namePlaceholder': 'z. B. Urlaub Italien 2026',
  'newGroup.nameErrorRequired': 'Bitte gib einen Gruppennamen ein.',
  'newGroup.nameErrorTooLong': 'Der Gruppenname darf maximal {{max}} Zeichen lang sein.',
  'newGroup.currencyLabel': 'Währung',
  'newGroup.currencyHint': 'Kann nach dem Erstellen nicht geändert werden.',
  'newGroup.currencySearchPlaceholder': 'Währung suchen (z. B. EUR, Dollar, Yen)…',
  'newGroup.currencySearchAriaLabel': 'Währungen durchsuchen',
  'newGroup.currencyCommonHeading': 'Häufige Währungen',
  'newGroup.currencyAllHeading': 'Alle Währungen',
  'newGroup.currencyNoResults': 'Keine passende Währung gefunden.',
  'newGroup.selfNameLabel': 'Dein Name',
  'newGroup.selfNamePlaceholder': 'z. B. Alex',
  'newGroup.selfNameHint': 'Wird automatisch als erster Teilnehmer angelegt.',
  'newGroup.selfNameErrorRequired': 'Bitte gib deinen Namen ein.',
  'newGroup.selfNameErrorTooLong': 'Dein Name darf maximal {{max}} Zeichen lang sein.',
  'newGroup.participantsLabel': 'Weitere Teilnehmer',
  'newGroup.participantsCount': '{{count}} / {{max}} gesamt',
  'newGroup.participantPlaceholder': 'Weitere Person hinzufügen',
  'newGroup.participantAddAriaLabel': 'Teilnehmer hinzufügen',
  'newGroup.participantRemoveAriaLabel': '{{name}} entfernen',
  'newGroup.participantErrorMin': 'Mindestens 1 weiterer Teilnehmer erforderlich.',
  'newGroup.participantErrorMax': 'Maximal {{max}} Teilnehmer insgesamt zulässig.',
  'newGroup.participantErrorNameEmpty': 'Bitte gib einen Teilnehmernamen ein.',
  'newGroup.participantErrorNameTooLong':
    'Ein Teilnehmername darf maximal {{max}} Zeichen lang sein.',
  'newGroup.submitButton': 'Erstellen',
  'newGroup.submittingButton': 'Wird erstellt…',
  'newGroup.createError':
    'Die Gruppe konnte lokal nicht erstellt werden. Bitte versuche es erneut.',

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
  'settings.transferSection': 'Gerätewechsel',
  'settings.transferSubtitle': 'Gespeicherte Gruppenlinks auf ein anderes Gerät übertragen.',
  'settings.transferSecurityNotice':
    'Der Export enthält die geheimen Schlüssel deiner Gruppen. Übertrage ihn nur direkt auf dein eigenes Gerät.',
  'settings.exportHeading': 'Links exportieren',
  'settings.exportEmptyHint': 'Noch keine lokalen Gruppen zum Exportieren vorhanden.',
  'settings.exportDownloadButton': 'Als Datei speichern (.json)',
  'settings.exportCopyButton': 'In Zwischenablage kopieren',
  'settings.exportDownloaded': 'Export-Datei gespeichert.',
  'settings.exportCopied': 'In Zwischenablage kopiert.',
  'settings.exportCopyFailed':
    'Zugriff auf die Zwischenablage fehlgeschlagen. Nutze stattdessen „Als Datei speichern“.',
  'settings.importHeading': 'Links importieren',
  'settings.importFileButton': 'Datei auswählen (.json)',
  'settings.importTextareaLabel': 'Oder exportiertes JSON einfügen',
  'settings.importTextareaPlaceholder': '{"format":"fsplit-links","version":1,…}',
  'settings.importSubmitButton': 'Importieren',
  'settings.importImportingButton': 'Wird importiert…',
  'settings.importErrorEmpty': 'Bitte füge exportiertes JSON ein oder wähle eine .json-Datei aus.',
  'settings.importErrorFileRead': 'Die ausgewählte Datei konnte nicht gelesen werden.',
  'settings.importErrorInvalidJson': 'Die Eingabe ist kein gültiges JSON.',
  'settings.importErrorInvalidFormat': 'Diese Datei ist kein gültiger fsplit-Link-Export.',
  'settings.importErrorUnsupportedVersion':
    'Dieser Export nutzt eine nicht unterstützte Version. Bitte aktualisiere fsplit.',
  'settings.importErrorInvalidOrigin': 'Der Export enthält eine ungültige Instanz-Adresse.',
  'settings.importErrorOriginMismatch':
    'Dieser Export stammt von {{importOrigin}}, nicht von {{expectedOrigin}}. Importe sind nur für dieselbe Instanz zulässig.',
  'settings.importErrorInvalidGroups':
    'Der Export enthält ungültige oder beschädigte Gruppeneinträge. Es wurde nichts importiert.',
  'settings.importSuccessNoneInFile': 'Der Export enthielt keine Gruppen.',
  'settings.importSuccessAllExistingOne': '1 Gruppe war bereits auf diesem Gerät vorhanden.',
  'settings.importSuccessAllExistingMany':
    'Alle {{count}} Gruppen waren bereits auf diesem Gerät vorhanden.',
  'settings.importSuccessImportedOne': '1 Gruppe importiert.',
  'settings.importSuccessImportedMany': '{{count}} Gruppen importiert.',
  'settings.importSuccessImportedAndSkippedOne':
    '1 Gruppe importiert, {{skipped}} bereits vorhanden.',
  'settings.importSuccessImportedAndSkippedMany':
    '{{imported}} Gruppen importiert, {{skipped}} bereits vorhanden.',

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
