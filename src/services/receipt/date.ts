// Receipt dates are printed in Ethiopian local time (UTC+3) and come in a few
// shapes. Parsing them as the server's local time would move payments by hours,
// so every date is built explicitly in Ethiopia time.

export type DateOrder = 'dmy' | 'mdy' | 'auto';

function ethiopiaDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return new Date(Date.UTC(year, month - 1, day, hour - 3, minute, second));
}

function parseClock(raw: string): { hour: number; minute: number; second: number } {
  const match = raw.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!match) return { hour: 0, minute: 0, second: 0 };
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const meridiem = (match[4] || '').toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  return { hour, minute, second };
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12
};

// "01-Jan-26 10:00 AM" is common in mobile bank screenshots.
function parseNamedMonth(text: string): Date | null {
  const match = text.match(
    /(\d{1,2})[\s/.-]+([A-Za-z]{3,9})[\s/.-]+(\d{2,4})(?:[, T]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?))?/i
  );
  if (!match?.[2]) return null;
  const monthWord = match[2];
  const month = MONTHS[monthWord.slice(0, 4).toLowerCase()] ?? MONTHS[monthWord.slice(0, 3).toLowerCase()];
  if (!month) return null;
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const clock = parseClock(match[4] || '');
  return ethiopiaDate(year, month, Number(match[1]), clock.hour, clock.minute, clock.second);
}

// "Dec 19, 2026 08:33 AM" is how the CBE mobile app prints the date.
function parseMonthFirst(text: string): Date | null {
  const pattern =
    /\b([A-Za-z]{3,9})[\s.]+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})(?:[, T]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?))?/gi;
  for (const match of text.matchAll(pattern)) {
    if (!match[1] || !match[2]) continue;
    const monthWord = match[1].toLowerCase();
    const month = MONTHS[monthWord.slice(0, 4)] ?? MONTHS[monthWord.slice(0, 3)];
    if (!month) continue;
    let year = Number(match[3]);
    if (year < 100) year += 2000;
    const clock = parseClock(match[4] || '');
    const date = ethiopiaDate(year, month, Number(match[2]), clock.hour, clock.minute, clock.second);
    if (date) return date;
  }
  return null;
}

// "13-12-2026 15:51:59", "13/12/2026 03:51 PM"
export function parseDatedText(raw: unknown, order: DateOrder = 'auto'): Date | null {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  // ISO values with an explicit timezone are unambiguous.
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const monthFirst = parseMonthFirst(text);
  if (monthFirst) return monthFirst;

  const named = parseNamedMonth(text);
  if (named) return named;

  // "2026-12-13 15:51:59" or "2026-12-13T15:51:59" (no zone: Ethiopia time).
  const iso = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T ]?(\d{1,2}:\d{2}(?::\d{2})?)?/);
  if (iso) {
    const clock = parseClock(iso[4] || '');
    return ethiopiaDate(Number(iso[1]), Number(iso[2]), Number(iso[3]), clock.hour, clock.minute, clock.second);
  }

  // "13-12-2026 15:51:59" / "13/12/2026"
  const short = text.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T](\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?))?/i);
  if (!short) return null;

  const first = Number(short[1]);
  const second = Number(short[2]);
  const year = Number(short[3]);
  const clock = parseClock(short[4] || '');

  let day = first;
  let month = second;
  if (order === 'mdy' || (order === 'auto' && first <= 12 && second > 12)) {
    day = second;
    month = first;
  }

  return ethiopiaDate(year, month, day, clock.hour, clock.minute, clock.second);
}

export function ageInMinutes(paidAt: Date, now: Date): number {
  return (now.getTime() - paidAt.getTime()) / 60000;
}
