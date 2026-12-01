import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(...inputs))
}

// Exchange suffixes Yahoo appends to a bare ticker (AAPL.US, RELIANCE.NS,
// OGDC.PSX, 0001.HK, 7203.T, ...). Single source of truth — the previous
// alternation was duplicated (with drifting lists) here and in the quote /
// price-history routes, and contained duplicate branches (`.AS` and `.TO`
// appeared twice) plus a `.L` branch that a longer suffix could shadow.
const EXCHANGE_SUFFIXES = [
  'PSX', 'NS', 'BO', 'KA', 'AS', 'SW', 'SS', 'SZ', 'BJ',
  'TW', 'T', 'KS', 'KQ', 'HK', 'SI', 'KL', 'AX', 'L',
  'DE', 'PA', 'TO', 'SA', 'MX', 'ME', 'IS', 'JK', 'BK',
  'VN', 'NG', 'CA', 'JO', 'SR', 'AE', 'EG', 'US',
] as const;

// Longest-first so `.SW` is not read as `.S` etc.; anchored to the end so a
// legitimate ticker (AT&T's "T", a symbol ending "CO") is never truncated.
const EXCHANGE_SUFFIX_RE = new RegExp(`\\.(${[...EXCHANGE_SUFFIXES].sort((a, b) => b.length - a.length).join('|')})$`, 'i');

/** Strip a trailing Yahoo exchange suffix: "OGDC.PSX" → "OGDC", "0001.HK" → "0001". */
export function stripExchangeSuffix(symbol: string): string {
  return symbol.trim().toUpperCase().replace(EXCHANGE_SUFFIX_RE, '');
}
