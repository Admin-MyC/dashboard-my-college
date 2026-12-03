import { College } from '../types';

export interface CollegeDemoStatus {
  durationMonths: 1 | 2;
  startDate: string;
  expirationDate: string;
  daysRemaining: number;
  expired: boolean;
  isExpiringSoon10Days: boolean;
}

export function normalizeIsoDate(input?: string | null): string {
  if (!input || typeof input !== 'string') return '';
  const trimmed = input.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return '';
}

export function getTodayIsoDate(): string {
  return new Date().toISOString().split('T')[0];
}

/**
 * Adds 1 or 2 calendar months to a YYYY-MM-DD date string, clamping day-of-month
 * so e.g. Jan 31 + 1 month becomes Feb 28 (or Feb 29 on leap years).
 */
export function addMonthsToIsoDate(baseDateStr: string | undefined | null, months: 1 | 2): string {
  const cleanBase = normalizeIsoDate(baseDateStr) || getTodayIsoDate();
  const [yStr, mStr, dStr] = cleanBase.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const day = Number(dStr);

  if (!year || monthIdx < 0 || monthIdx > 11 || !day) {
    const fallback = new Date();
    fallback.setUTCMonth(fallback.getUTCMonth() + months);
    return fallback.toISOString().split('T')[0];
  }

  const targetMonthTotal = monthIdx + months;
  const targetYear = year + Math.floor(targetMonthTotal / 12);
  const targetMonthIdx = targetMonthTotal % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);

  return new Date(Date.UTC(targetYear, targetMonthIdx, clampedDay)).toISOString().split('T')[0];
}

export function getCollegeDemoStatus(college?: College | null): CollegeDemoStatus | null {
  if (!college || college.operacion !== 'demo') return null;

  const durationMonths: 1 | 2 = college.demoDuracionMeses === 2 ? 2 : 1;
  const startDate = normalizeIsoDate(college.creadoEn) || getTodayIsoDate();
  const expirationDate =
    normalizeIsoDate(college.fechaExpiracionDemo) ||
    addMonthsToIsoDate(startDate, durationMonths);

  const todayStr = getTodayIsoDate();
  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const expMs = Date.parse(`${expirationDate}T00:00:00Z`);

  const daysRemaining =
    !isNaN(todayMs) && !isNaN(expMs)
      ? Math.round((expMs - todayMs) / (1000 * 60 * 60 * 24))
      : 30;

  const expired = daysRemaining <= 0;
  const isExpiringSoon10Days = !expired && daysRemaining >= 1 && daysRemaining <= 10;

  return {
    durationMonths,
    startDate,
    expirationDate,
    daysRemaining,
    expired,
    isExpiringSoon10Days,
  };
}
