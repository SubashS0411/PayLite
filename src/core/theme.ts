export interface ThemePreset {
  id: string;
  name: string;
  hex: string;
}

export const DEFAULT_CHECKOUT_ACCENT = '#3D52A0';

export const CHECKOUT_THEME_PRESETS: readonly ThemePreset[] = [
  { id: 'indigo', name: 'PayLite Indigo', hex: '#3D52A0' },
  { id: 'cobalt', name: 'Cobalt Blue', hex: '#1D4ED8' },
  { id: 'teal', name: 'Deep Teal', hex: '#0F766E' },
  { id: 'emerald', name: 'Emerald', hex: '#15803D' },
  { id: 'slate', name: 'Royal Slate', hex: '#334155' },
  { id: 'plum', name: 'Deep Plum', hex: '#6D28D9' },
  { id: 'wine', name: 'Crimson Wine', hex: '#9F1239' },
  { id: 'amber', name: 'Warm Amber', hex: '#B45309' },
];

export function isValidHexColor(input: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(input.trim());
}

export function normalizeHexColor(input: string): { ok: true; hex: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (/^#[0-9a-fA-F]{3}$/.test(withHash)) {
    const r = withHash[1];
    const g = withHash[2];
    const b = withHash[3];
    return { ok: true, hex: `#${r}${r}${g}${g}${b}${b}`.toUpperCase() };
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(withHash)) {
    return { ok: false, error: 'Enter a valid 6-digit hex color (for example #3D52A0).' };
  }
  return { ok: true, hex: withHash.toUpperCase() };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = isValidHexColor(hex) ? hex.slice(1) : DEFAULT_CHECKOUT_ACCENT.slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

export function shiftHexLuminance(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  if (factor >= 0) {
    return rgbToHex(r + (255 - r) * factor, g + (255 - g) * factor, b + (255 - b) * factor);
  }
  const scale = 1 + factor;
  return rgbToHex(r * scale, g * scale, b * scale);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

export function getAccessibleButtonPalette(accentHex: string): {
  base: string;
  top: string;
  bottom: string;
  border: string;
  tintSoft: string;
  tintMid: string;
  textColor: string;
  contrast: number;
} {
  const normalized = normalizeHexColor(accentHex);
  const base = normalized.ok ? normalized.hex : DEFAULT_CHECKOUT_ACCENT;
  const whiteContrast = contrastRatio(base, '#FFFFFF');
  const darkContrast = contrastRatio(base, '#0F172A');
  const useWhite = whiteContrast >= darkContrast;
  return {
    base,
    top: shiftHexLuminance(base, 0.12),
    bottom: shiftHexLuminance(base, -0.06),
    border: shiftHexLuminance(base, -0.18),
    tintSoft: shiftHexLuminance(base, 0.88),
    tintMid: shiftHexLuminance(base, 0.68),
    textColor: useWhite ? '#FFFFFF' : '#0F172A',
    contrast: useWhite ? whiteContrast : darkContrast,
  };
}
