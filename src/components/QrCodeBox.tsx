import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCodeBox({ value, size = 148 }: { value: string; size?: number }) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toString(value, {
      type: 'svg',
      width: size,
      margin: 1,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((svg) => {
        if (active) setSvgMarkup(svg);
      })
      .catch(() => {
        if (active) setSvgMarkup('');
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  return (
    <div
      className="inline-flex items-center justify-center rounded-xl bg-white p-2.5 border border-[#E4E1F0] shadow-xs"
      style={{ width: size + 20, height: size + 20 }}
      aria-label={`QR code for ${value}`}
    >
      {svgMarkup ? (
        <div
          className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svgMarkup }}
        />
      ) : (
        <div className="h-full w-full rounded-md bg-[#F4F2FA]" />
      )}
    </div>
  );
}
