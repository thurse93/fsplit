export const en = {
  'app.name': 'fsplit',
  'app.loading': 'Loading…',
  'app.storageErrorTitle': 'Local storage unavailable',
  'app.storageErrorBody':
    'fsplit could not open your browser’s local database (IndexedDB). Please check private browsing or storage permissions and reload.',

  'common.back': 'Back',
  'common.close': 'Close',
  'common.retry': 'Try again',
  'common.backToOverview': 'Back to overview',
  'common.settings': 'Settings',

  'home.settingsAriaLabel': 'Open app settings',
  'home.placeholderTitle': 'Your groups',
  'home.placeholderBody':
    'The app shell and localization foundation are ready. The local group list and creation flow will be added in the next step.',

  'group.backAriaLabel': 'Back to group overview',
  'group.placeholderBody':
    'Group link verified and loaded locally. Expenses, balances, and settings will be added in the next step.',
  'group.statusLocalPending': 'Local only',
  'group.statusActive': 'Synced',
  'group.statusExpired': 'Expired · Read-only',

  'settings.title': 'App settings',
  'settings.languageSection': 'Language',
  'settings.languageHint': 'Changes apply immediately and are saved on this device.',
  'settings.languageAriaGroup': 'Select interface language',

  'linkStatus.loadingTitle': 'Opening group…',
  'linkStatus.loadingBody': 'Checking encrypted group data from the server.',
  'linkStatus.notFoundTitle': 'Group not found',
  'linkStatus.notFoundBody': 'This group could not be found on the server. Possible reasons:',
  'linkStatus.notFoundReasonInvalid': 'The link is incomplete or was typed incorrectly.',
  'linkStatus.notFoundReasonExpired': 'The group expired due to inactivity on the server.',
  'linkStatus.notFoundReasonOfflineCreator':
    'The person who created the group has not synced online yet.',
  'linkStatus.offlineTitle': 'No connection',
  'linkStatus.offlineBody':
    'The group cannot be loaded right now because the server is unreachable.',
  'linkStatus.invalidTitle': 'Invalid group link',
  'linkStatus.invalidBody':
    'This link is malformed or missing its secret key. Ask the sender to share the full group link again.',
  'linkStatus.unsupportedVersionTitle': 'Unsupported link version',
  'linkStatus.unsupportedVersionBody':
    'This link uses protocol version v{{version}}, which is not supported by this version of fsplit. Please update the app.',
  'linkStatus.corruptedTitle': 'Unable to decrypt group',
  'linkStatus.corruptedBody': 'The encrypted group data could not be verified with this link key.',
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;
