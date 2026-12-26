import { describe, expect, it } from 'vitest';
import { buildGroupUrl, generateGroupSecret } from '../crypto';
import { buildQrCodeSvg } from './qrCodeSvg';

describe('buildQrCodeSvg', () => {
  it('generates a deterministic SVG path with a 4-module quiet zone for a group link', () => {
    const secret = generateGroupSecret();
    const url = buildGroupUrl('https://fsplit.example.com', secret);

    const first = buildQrCodeSvg(url);
    const second = buildQrCodeSvg(url);

    expect(first).toEqual(second);
    expect(first.quietZone).toBe(4);
    expect(first.moduleCount).toBeGreaterThanOrEqual(29);
    expect(first.viewBoxSize).toBe(first.moduleCount + 8);
    expect(first.pathData.length).toBeGreaterThan(0);

    // Top-left finder pattern starts at (0, 0) in matrix coordinates -> (4, 4) with quiet zone,
    // and spans 7 consecutive dark modules across the top border.
    expect(first.pathData.startsWith('M4 4h7v1h-7z')).toBe(true);
  });

  it('produces different SVG paths for different group links', () => {
    const urlA = buildGroupUrl('https://fsplit.example.com', generateGroupSecret());
    const urlB = buildGroupUrl('https://fsplit.example.com', generateGroupSecret());

    expect(buildQrCodeSvg(urlA).pathData).not.toBe(buildQrCodeSvg(urlB).pathData);
  });
});
