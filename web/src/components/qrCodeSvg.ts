import QRCode from 'qrcode';

export interface QrCodeSvgData {
  /** Total width and height of the SVG viewBox including the quiet zone. */
  readonly viewBoxSize: number;
  /** Width and height of the raw QR matrix without the quiet zone. */
  readonly moduleCount: number;
  /** Quiet zone thickness in modules on each side (ISO/IEC 18004 standard is 4). */
  readonly quietZone: number;
  /** Compact SVG path drawing all dark modules as merged horizontal runs. */
  readonly pathData: string;
}

const DEFAULT_QUIET_ZONE = 4;

/**
 * Generates deterministic, scanner-friendly SVG path data for a QR code
 * without relying on Canvas or raw HTML injection.
 */
export function buildQrCodeSvg(
  value: string,
  quietZone: number = DEFAULT_QUIET_ZONE,
): QrCodeSvgData {
  const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const commands: string[] = [];

  for (let row = 0; row < moduleCount; row += 1) {
    let col = 0;
    while (col < moduleCount) {
      if (qr.modules.get(row, col) === 0) {
        col += 1;
        continue;
      }

      const runStart = col;
      while (col < moduleCount && qr.modules.get(row, col) !== 0) {
        col += 1;
      }

      const runLength = col - runStart;
      commands.push(`M${runStart + quietZone} ${row + quietZone}h${runLength}v1h-${runLength}z`);
    }
  }

  return {
    viewBoxSize: moduleCount + quietZone * 2,
    moduleCount,
    quietZone,
    pathData: commands.join(''),
  };
}
