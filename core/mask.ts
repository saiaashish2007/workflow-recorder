import type { MaskedValue } from './types';

export const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function looseForm(s: string): string {
  const c = clean(s).toLowerCase();
  const n = c.replace(/^[($€£¥]+|[)]+$/g, '').replace(/,/g, '').trim();
  return /^-?\d+(\.\d+)?$/.test(n) ? String(Number(n)) : c;
}

export function valueKind(s: string): MaskedValue['kind'] {
  const c = clean(s);
  if (!c) return 'empty';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return 'email';
  if (/^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(c)) return 'date';
  if (/^[($€£¥-]*\d[\d,]*(\.\d+)?\)?%?$/.test(c)) return 'number';
  if (/^\+?[\d\s().-]{7,}$/.test(c)) return 'phone';
  return 'text';
}

export function newSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(secret: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return [...sig.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function maskValue(secret: string, raw: string): Promise<MaskedValue> {
  const exact = clean(raw);
  return {
    fp: await hmac(secret, 'exact:' + exact),
    loose: await hmac(secret, 'loose:' + looseForm(raw)),
    len: exact.length,
    kind: valueKind(raw),
  };
}

/** Removes emails and numbers of three or more digits from interface text. */
export const scrub = (s: string) =>
  clean(s).replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '…').replace(/\d[\d,.-]*\d{2,}|\d{3,}/g, '#');

function maskSegment(seg: string): string {
  let d = seg;
  try { d = decodeURIComponent(seg); } catch { /* keep the raw segment */ }
  const isId = /^\d+$/.test(d) || /\d{3,}/.test(d) || /@|\s/.test(d) || d.length > 40 || (/^[0-9a-f-]{8,}$/i.test(d) && /\d/.test(d));
  return isId ? ':id' : seg;
}

/** Splits an address into the part that is safe to keep and whether anything was removed. */
export function maskUrl(raw: string): { origin: string; path: string; masked: boolean } {
  const u = new URL(raw);
  const route = u.hash.startsWith('#/') ? u.hash : '';
  const [hashPath, hashQuery] = route.split('?');
  const path = u.pathname.split('/').map(maskSegment).join('/') + (hashPath ? hashPath.split('/').map(maskSegment).join('/') : '');
  return { origin: u.origin, path, masked: path.includes(':id') || !!u.search || !!hashQuery };
}
