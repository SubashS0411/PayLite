import { useId } from 'react';
import {
  DEFAULT_CHECKOUT_ACCENT,
  getAccessibleButtonPalette,
  shiftHexLuminance,
} from '../core/theme';

export function PayLiteLogo({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'h-7 w-7 rounded-lg text-sm' : 'h-8 w-8 rounded-lg text-base';
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <span
        className={`${box} inline-flex items-center justify-center font-bold text-white shadow-xs`}
        style={{
          background: 'linear-gradient(145deg, #4F68C2 0%, #3D52A0 100%)',
        }}
        aria-hidden="true"
      >
        P
      </span>
      <span className={`${size === 'sm' ? 'text-base' : 'text-[17px]'} font-bold tracking-tight text-[#0F172A]`}>
        PayLite
      </span>
    </span>
  );
}

/**
 * Metallic architectural shield medallion for the hosted checkout screen,
 * adapting dynamically to the merchant's selected accent color.
 */
export function ShieldMedallion({ accentColor }: { accentColor?: string }) {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const shieldGradId = `plShield-${safeId}`;
  const rimGradId = `plShieldRim-${safeId}`;

  const palette = getAccessibleButtonPalette(accentColor || DEFAULT_CHECKOUT_ACCENT);
  const shieldHighlight = shiftHexLuminance(palette.base, 0.28);
  const haloBorder = shiftHexLuminance(palette.base, 0.56);
  const rimTint = shiftHexLuminance(palette.base, 0.34);

  return (
    <div
      className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border shadow-md transition-colors duration-200"
      style={{
        borderColor: haloBorder,
        background: `linear-gradient(160deg, #F8FAFC 0%, ${palette.tintSoft} 55%, ${palette.tintMid} 100%)`,
      }}
      aria-hidden="true"
    >
      <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
        <defs>
          <linearGradient id={shieldGradId} x1="6" y1="4" x2="30" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={shieldHighlight} />
            <stop offset="50%" stopColor={palette.base} />
            <stop offset="100%" stopColor={palette.border} />
          </linearGradient>
          <linearGradient id={rimGradId} x1="8" y1="4" x2="28" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.9" />
            <stop offset="100%" stopColor={rimTint} stopOpacity="0.35" />
          </linearGradient>
        </defs>
        <path
          d="M18 4L6 8.8V17.4C6 24.4 11.1 30.8 18 32.5C24.9 30.8 30 24.4 30 17.4V8.8L18 4Z"
          fill={`url(#${shieldGradId})`}
          stroke={`url(#${rimGradId})`}
          strokeWidth="1.2"
        />
        <path
          d="M13.5 18.2L16.7 21.4L23 14.8"
          stroke={palette.textColor}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

/**
 * Stepped architectural podium visual echoing the reference palette sheet
 * for the Login and Create Account split panels.
 */
export function ArchitecturalVaultVisual() {
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-[#CBD5EC] shadow-md"
      style={{
        background: 'linear-gradient(145deg, #F0EFFA 0%, #CFD9F2 48%, #7091E6 100%)',
        aspectRatio: '16 / 10',
      }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 480 300" className="h-full w-full" fill="none">
        <defs>
          <linearGradient id="pTop" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#E4E1F5" />
          </linearGradient>
          <linearGradient id="pLeft" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#DCE2F5" />
            <stop offset="100%" stopColor="#ADBBDA" />
          </linearGradient>
          <linearGradient id="pRight" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#94A6D1" />
            <stop offset="100%" stopColor="#5D76BD" />
          </linearGradient>
          <linearGradient id="glassCard" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#7091E6" stopOpacity="0.22" />
          </linearGradient>
          <linearGradient id="coinGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#8697C4" />
            <stop offset="50%" stopColor="#F5F7FE" />
            <stop offset="100%" stopColor="#3D52A0" />
          </linearGradient>
        </defs>

        {/* Left stepped pedestal */}
        <polygon points="90,150 185,105 260,142 165,188" fill="url(#pTop)" />
        <polygon points="90,150 165,188 165,300 90,262" fill="url(#pLeft)" />
        <polygon points="165,188 260,142 260,300 165,300" fill="url(#pRight)" />

        {/* Back tall pedestal */}
        <polygon points="210,108 320,56 420,106 310,158" fill="url(#pTop)" />
        <polygon points="210,108 310,158 310,300 210,250" fill="url(#pLeft)" />
        <polygon points="310,158 420,106 420,300 310,300" fill="url(#pRight)" />

        {/* Foreground pedestal */}
        <polygon points="180,222 290,170 390,218 280,270" fill="url(#pTop)" />
        <polygon points="180,222 280,270 280,300 180,295" fill="url(#pLeft)" />
        <polygon points="280,270 390,218 390,300 280,300" fill="url(#pRight)" />

        {/* Floating glass payment card */}
        <g transform="translate(88 68) rotate(-14)">
          <rect width="128" height="80" rx="12" fill="url(#glassCard)" stroke="#FFFFFF" strokeOpacity="0.85" strokeWidth="1.5" />
          <rect x="16" y="18" width="24" height="18" rx="4" fill="#FFFFFF" fillOpacity="0.65" />
          <rect x="16" y="54" width="62" height="6" rx="3" fill="#3D52A0" fillOpacity="0.35" />
          <rect x="16" y="64" width="38" height="4" rx="2" fill="#3D52A0" fillOpacity="0.2" />
        </g>

        {/* Metallic coin stack */}
        <g transform="translate(275 110)">
          <ellipse cx="32" cy="84" rx="32" ry="12" fill="#3D52A0" fillOpacity="0.22" />
          {[68, 56, 44, 32, 20].map((y) => (
            <g key={y}>
              <path d={`M0 ${y} L0 ${y + 10} A32 11 0 0 0 64 ${y + 10} L64 ${y} Z`} fill="url(#coinGrad)" />
              <ellipse cx="32" cy={y} rx="32" ry="11" fill="#F1F4FD" stroke="#ADBBDA" strokeWidth="1" />
            </g>
          ))}
        </g>

        {/* Single verified coin in front */}
        <g transform="translate(212 198)">
          <ellipse cx="26" cy="18" rx="26" ry="9" fill="#3D52A0" fillOpacity="0.18" />
          <path d="M0 6 L0 14 A26 9 0 0 0 52 14 L52 6 Z" fill="url(#coinGrad)" />
          <ellipse cx="26" cy="6" rx="26" ry="9" fill="#FFFFFF" stroke="#ADBBDA" strokeWidth="1" />
          <path d="M19 6 L24 9 L33 3" stroke="#3D52A0" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </svg>
    </div>
  );
}
