export type CryptoErrorCode =
  | 'invalid_secret'
  | 'invalid_group_id'
  | 'invalid_event_id'
  | 'unsupported_version'
  | 'invalid_envelope'
  | 'payload_too_large'
  | 'decryption_failed'
  | 'invalid_plaintext';

/**
 * Typed error raised by the fsplit client crypto module.
 */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}
