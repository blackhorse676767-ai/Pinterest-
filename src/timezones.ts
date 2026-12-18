export const DEFAULT_TIMEZONE = 'Asia/Karachi';

export interface TimeZoneNowParts {
  dateStr: string;
  year: number;
  monthIndex: number;
  day: number;
  hours: number;
  minutes: number;
  totalMinutes: number;
}

export interface WorldTimeZoneOption {
  iana: string;
  countryCityLabel: string;
  shortLabel: string;
  offsetLabel: string;
  label: string;
}

const FEATURED_COUNTRY_TIMEZONES: Array<{ iana: string; label: string }> = [
  { iana: 'Asia/Karachi', label: 'Pakistan (Karachi / Islamabad / Lahore)' },
  { iana: 'Asia/Dubai', label: 'United Arab Emirates (Dubai / Abu Dhabi)' },
  { iana: 'Asia/Riyadh', label: 'Saudi Arabia (Riyadh / Jeddah)' },
  { iana: 'Asia/Qatar', label: 'Qatar (Doha)' },
  { iana: 'Asia/Kuwait', label: 'Kuwait (Kuwait City)' },
  { iana: 'Asia/Kolkata', label: 'India (New Delhi / Mumbai)' },
  { iana: 'Asia/Dhaka', label: 'Bangladesh (Dhaka)' },
  { iana: 'Asia/Kabul', label: 'Afghanistan (Kabul)' },
  { iana: 'Europe/London', label: 'United Kingdom (London)' },
  { iana: 'America/New_York', label: 'United States — Eastern (New York)' },
  { iana: 'America/Chicago', label: 'United States — Central (Chicago)' },
  { iana: 'America/Denver', label: 'United States — Mountain (Denver)' },
  { iana: 'America/Los_Angeles', label: 'United States — Pacific (Los Angeles)' },
  { iana: 'America/Toronto', label: 'Canada — Eastern (Toronto)' },
  { iana: 'America/Vancouver', label: 'Canada — Pacific (Vancouver)' },
  { iana: 'Europe/Berlin', label: 'Germany (Berlin)' },
  { iana: 'Europe/Paris', label: 'France (Paris)' },
  { iana: 'Europe/Madrid', label: 'Spain (Madrid)' },
  { iana: 'Europe/Rome', label: 'Italy (Rome)' },
  { iana: 'Europe/Amsterdam', label: 'Netherlands (Amsterdam)' },
  { iana: 'Europe/Istanbul', label: 'Turkey (Istanbul)' },
  { iana: 'Asia/Singapore', label: 'Singapore' },
  { iana: 'Asia/Kuala_Lumpur', label: 'Malaysia (Kuala Lumpur)' },
  { iana: 'Asia/Jakarta', label: 'Indonesia (Jakarta)' },
  { iana: 'Asia/Tokyo', label: 'Japan (Tokyo)' },
  { iana: 'Asia/Seoul', label: 'South Korea (Seoul)' },
  { iana: 'Asia/Shanghai', label: 'China (Beijing / Shanghai)' },
  { iana: 'Australia/Sydney', label: 'Australia — Eastern (Sydney)' },
  { iana: 'Australia/Melbourne', label: 'Australia — Victoria (Melbourne)' },
  { iana: 'Australia/Perth', label: 'Australia — Western (Perth)' },
  { iana: 'Pacific/Auckland', label: 'New Zealand (Auckland)' },
  { iana: 'Africa/Cairo', label: 'Egypt (Cairo)' },
  { iana: 'Africa/Johannesburg', label: 'South Africa (Johannesburg)' },
  { iana: 'Africa/Lagos', label: 'Nigeria (Lagos)' },
  { iana: 'America/Sao_Paulo', label: 'Brazil (São Paulo)' },
  { iana: 'America/Mexico_City', label: 'Mexico (Mexico City)' },
  { iana: 'UTC', label: 'UTC (Coordinated Universal Time)' },
];

const FEATURED_LABEL_MAP = new Map(FEATURED_COUNTRY_TIMEZONES.map((z) => [z.iana, z.label]));

const ALIAS_MAP: Record<string, string> = {
  PKT: 'Asia/Karachi',
  'ASIA/KARACHI': 'Asia/Karachi',
  'UTC+5': 'Asia/Karachi',
  IST: 'Asia/Kolkata',
  EST: 'America/New_York',
  EDT: 'America/New_York',
  CST: 'America/Chicago',
  MST: 'America/Denver',
  PST: 'America/Los_Angeles',
  GMT: 'Europe/London',
  BST: 'Europe/London',
  GST: 'Asia/Dubai',
};

export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolveIanaTimeZone(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return DEFAULT_TIMEZONE;
  const alias = ALIAS_MAP[trimmed.toUpperCase()];
  if (alias && isValidIanaTimeZone(alias)) return alias;
  if (isValidIanaTimeZone(trimmed)) {
    try {
      const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone;
      if (resolved === 'Asia/Calcutta') return 'Asia/Kolkata';
      return resolved || trimmed;
    } catch {
      return trimmed;
    }
  }
  return DEFAULT_TIMEZONE;
}

export function getNowPartsInZone(timeZone: string = DEFAULT_TIMEZONE, now = new Date()): TimeZoneNowParts {
  const resolved = resolveIanaTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: resolved,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(now);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const val = parts.find((p) => p.type === type)?.value;
    return Number(val ?? 0);
  };
  const year = lookup('year');
  const month = lookup('month');
  const day = lookup('day');
  const rawHours = lookup('hour');
  const hours = rawHours === 24 ? 0 : rawHours;
  const minutes = lookup('minute');
  const monthIndex = Math.max(0, month - 1);
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    dateStr,
    year,
    monthIndex,
    day,
    hours,
    minutes,
    totalMinutes: hours * 60 + minutes,
  };
}

export function zonedWallTimeToUtcDate(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string = DEFAULT_TIMEZONE
): Date {
  const resolved = resolveIanaTimeZone(timeZone);
  let utcMs = Date.UTC(year, monthIndex, day, hour, minute, 0);
  const targetUtcAsWall = utcMs;

  for (let pass = 0; pass < 3; pass++) {
    const actual = getNowPartsInZone(resolved, new Date(utcMs));
    const actualUtcAsWall = Date.UTC(actual.year, actual.monthIndex, actual.day, actual.hours, actual.minutes, 0);
    const diffMs = targetUtcAsWall - actualUtcAsWall;
    if (diffMs === 0) break;
    utcMs += diffMs;
  }

  return new Date(utcMs);
}

export function getTimeZoneShortLabel(timeZone: string = DEFAULT_TIMEZONE, date = new Date()): string {
  const resolved = resolveIanaTimeZone(timeZone);
  if (resolved === 'Asia/Karachi') return 'PKT';
  if (resolved === 'UTC' || resolved === 'Etc/UTC') return 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: resolved,
      timeZoneName: 'short',
    }).formatToParts(date);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value?.trim();
    if (name) return name;
  } catch {
    // Ignore formatting failure
  }
  return resolved;
}

export function getTimeZoneOffsetLabel(timeZone: string = DEFAULT_TIMEZONE, date = new Date()): string {
  const resolved = resolveIanaTimeZone(timeZone);
  const local = getNowPartsInZone(resolved, date);
  const localAsUtc = Date.UTC(local.year, local.monthIndex, local.day, local.hours, local.minutes, 0);
  const utcTrunc = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    0
  );
  const offsetMinutes = Math.round((localAsUtc - utcTrunc) / 60000);
  if (offsetMinutes === 0) return 'UTC+0';
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm === 0 ? `UTC${sign}${hh}` : `UTC${sign}${hh}:${String(mm).padStart(2, '0')}`;
}

export function getTimeZoneCountryCityLabel(timeZone: string = DEFAULT_TIMEZONE): string {
  const resolved = resolveIanaTimeZone(timeZone);
  const featured = FEATURED_LABEL_MAP.get(resolved);
  if (featured) return featured;
  return resolved.replace(/_/g, ' ').replace(/\//g, ' — ');
}

export function getTimeZoneFullDisplay(timeZone: string = DEFAULT_TIMEZONE, date = new Date()): string {
  const resolved = resolveIanaTimeZone(timeZone);
  const countryCity = getTimeZoneCountryCityLabel(resolved);
  const shortLabel = getTimeZoneShortLabel(resolved, date);
  const offsetLabel = getTimeZoneOffsetLabel(resolved, date);
  return shortLabel === offsetLabel || shortLabel.startsWith('GMT')
    ? `${countryCity} (${offsetLabel})`
    : `${countryCity} · ${shortLabel} (${offsetLabel})`;
}

export function formatCurrentWallTimeInZone(timeZone: string = DEFAULT_TIMEZONE, date = new Date()): string {
  const resolved = resolveIanaTimeZone(timeZone);
  const shortLabel = getTimeZoneShortLabel(resolved, date);
  const formatted = date.toLocaleString(undefined, {
    timeZone: resolved,
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatted} ${shortLabel}`;
}

export function getWorldTimeZoneOptions(date = new Date()): WorldTimeZoneOption[] {
  const supported =
    typeof Intl !== 'undefined' && typeof (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf === 'function'
      ? (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone')
      : [];

  const seen = new Set<string>();
  const orderedIds: string[] = [];

  for (const item of FEATURED_COUNTRY_TIMEZONES) {
    const resolved = resolveIanaTimeZone(item.iana);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      orderedIds.push(resolved);
    }
  }

  for (const rawZone of supported) {
    const resolved = resolveIanaTimeZone(rawZone);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      orderedIds.push(resolved);
    }
  }

  return orderedIds.map((iana) => {
    const countryCityLabel = getTimeZoneCountryCityLabel(iana);
    const shortLabel = getTimeZoneShortLabel(iana, date);
    const offsetLabel = getTimeZoneOffsetLabel(iana, date);
    const label =
      shortLabel === offsetLabel || shortLabel.startsWith('GMT')
        ? `${countryCityLabel} (${offsetLabel})`
        : `${countryCityLabel} · ${shortLabel} (${offsetLabel})`;
    return {
      iana,
      countryCityLabel,
      shortLabel,
      offsetLabel,
      label,
    };
  });
}
