import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKOUT_THEME_PRESETS,
  DEFAULT_CHECKOUT_ACCENT,
  getAccessibleButtonPalette,
  isValidHexColor,
  normalizeHexColor,
} from './theme.ts';

test('normalizeHexColor handles 3-digit, 6-digit, and hashless hex strings', () => {
  assert.deepEqual(normalizeHexColor('#3d52a0'), { ok: true, hex: '#3D52A0' });
  assert.deepEqual(normalizeHexColor('0f766e'), { ok: true, hex: '#0F766E' });
  assert.deepEqual(normalizeHexColor('#abc'), { ok: true, hex: '#AABBCC' });
  assert.equal(normalizeHexColor('#zzzzzz').ok, false);
  assert.equal(normalizeHexColor('blue').ok, false);
  assert.equal(normalizeHexColor('#12345').ok, false);
});

test('all preset swatches are valid unique hex colors with >= 4.5 contrast', () => {
  const seen = new Set<string>();
  for (const preset of CHECKOUT_THEME_PRESETS) {
    assert.equal(isValidHexColor(preset.hex), true, `Invalid hex for ${preset.id}`);
    assert.equal(seen.has(preset.hex), false, `Duplicate hex ${preset.hex}`);
    seen.add(preset.hex);
    const palette = getAccessibleButtonPalette(preset.hex);
    assert.equal(palette.contrast >= 4.5, true, `Expected >= 4.5 contrast for ${preset.id}, got ${palette.contrast}`);
  }
});

test('getAccessibleButtonPalette flips to dark ink on bright custom colors', () => {
  const darkPalette = getAccessibleButtonPalette(DEFAULT_CHECKOUT_ACCENT);
  assert.equal(darkPalette.textColor, '#FFFFFF');

  const brightPalette = getAccessibleButtonPalette('#FDE047');
  assert.equal(brightPalette.textColor, '#0F172A');
  assert.equal(brightPalette.contrast >= 4.5, true);
});
