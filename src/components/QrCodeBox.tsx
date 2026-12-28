import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCodeBox({ value, size = 148 }: { value: string; size?: number }) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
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
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={`QR code for ${value}`}
          width={size}
          height={size}
          className="h-full w-full rounded-sm"
        />
      ) : (
        <div className="h-full w-full rounded-md bg-[#F4F2FA]" />
      )}
    </div>
  );
}
