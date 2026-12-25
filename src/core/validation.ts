export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function isValidPayerVpa(vpa: string): boolean {
  const trimmed = vpa.trim();
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9._-]{2,32}$/.test(trimmed);
}

export function isValidOrderId(orderId: string): boolean {
  const trimmed = orderId.trim();
  return /^[a-zA-Z0-9_-]{3,64}$/.test(trimmed);
}

export function maskPayerVpa(vpa: string): string {
  const [local, domain] = vpa.split('@');
  if (!domain) return '***';
  const visible = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2);
  return `${visible}***@${domain}`;
}
