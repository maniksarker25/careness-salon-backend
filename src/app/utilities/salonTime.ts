import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(customParseFormat);
dayjs.extend(utc);
dayjs.extend(timezone);

// all salons are in Germany; times are interpreted in this zone, not the server's
export const SALON_TIMEZONE = 'Europe/Berlin';

/** Salon-local "YYYY-MM-DD" + "HH:mm" to UTC instant (DST-aware). */
export const toSalonDateTime = (date: string | Date, time: string): Date => {
  const dateStr =
    typeof date === 'string' ? date.slice(0, 10) : dayjs(date).format('YYYY-MM-DD');
  return dayjs.tz(`${dateStr} ${time}`, 'YYYY-MM-DD HH:mm', SALON_TIMEZONE).toDate();
};

export const formatSalonTime = (date: Date): string =>
  dayjs(date).tz(SALON_TIMEZONE).format('HH:mm');

export const formatSalonDate = (date: Date = new Date()): string =>
  dayjs(date).tz(SALON_TIMEZONE).format('YYYY-MM-DD');

export const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/** True if `value` is a real calendar date in "YYYY-MM-DD" form. */
export const isValidDateOnly = (value: unknown): value is string =>
  typeof value === 'string' &&
  DATE_ONLY_REGEX.test(value) &&
  dayjs.utc(value, 'YYYY-MM-DD', true).isValid();

/** Weekday name of a calendar date (timezone independent). */
export const getSalonWeekday = (date: string | Date): string => {
  const dateStr =
    typeof date === 'string' ? date.slice(0, 10) : formatSalonDate(date);
  return dayjs.utc(dateStr).format('dddd');
};

/** The next `count` calendar dates starting today (salon time), as "YYYY-MM-DD". */
export const getUpcomingSalonDates = (count: number): string[] => {
  const today = dayjs.utc(formatSalonDate());
  return Array.from({ length: count }, (_, i) =>
    today.add(i, 'day').format('YYYY-MM-DD'),
  );
};

// Use instead of setHours/new Date(y, m), which depend on the server timezone

type SalonUnit = 'day' | 'month' | 'year';

/** Start (00:00:00.000 salon time) of the day/month/year containing `date`. */
export const startOfSalon = (unit: SalonUnit, date: Date = new Date()): Date =>
  dayjs(date).tz(SALON_TIMEZONE).startOf(unit).toDate();

/** End (last millisecond, salon time) of the day/month/year containing `date`. */
export const endOfSalon = (unit: SalonUnit, date: Date = new Date()): Date =>
  dayjs(date).tz(SALON_TIMEZONE).endOf(unit).toDate();

/** Start of the month `offset` months away from the month of `date` (-1 = previous). */
export const startOfSalonMonthOffset = (
  offset: number,
  date: Date = new Date(),
): Date =>
  dayjs(date).tz(SALON_TIMEZONE).startOf('month').add(offset, 'month').toDate();

/** Start of the given calendar year (e.g. 2026) in salon time. */
export const startOfSalonYear = (year: number): Date =>
  dayjs.tz(`${year}-01-01 00:00`, 'YYYY-MM-DD HH:mm', SALON_TIMEZONE).toDate();

/** End of the given calendar year in salon time. */
export const endOfSalonYear = (year: number): Date =>
  dayjs
    .tz(`${year}-12-31 00:00`, 'YYYY-MM-DD HH:mm', SALON_TIMEZONE)
    .endOf('day')
    .toDate();

/** "DD/MM/YY" of the instant in salon time, e.g. "12/02/24". */
export const formatSalonDisplayDate = (date: Date): string =>
  dayjs(date).tz(SALON_TIMEZONE).format('DD/MM/YY');

/** 12-hour clock of the instant in salon time, e.g. "5:00 pm", "12:30 am". */
export const formatSalonDisplayTime = (date: Date): string =>
  dayjs(date).tz(SALON_TIMEZONE).format('h:mm a');

/** Timestamp "YYYYMMDDHHmmss" of the instant in salon time (file names etc.). */
export const formatSalonCompactTimestamp = (date: Date = new Date()): string =>
  dayjs(date).tz(SALON_TIMEZONE).format('YYYYMMDDHHmmss');

/** Display date in salon time: "28.11.2026" (de) or "28/11/2026" (en). */
export const formatSalonDateForLang = (
  date: Date,
  lang: 'de' | 'en',
): string =>
  dayjs(date)
    .tz(SALON_TIMEZONE)
    .format(lang === 'de' ? 'DD.MM.YYYY' : 'DD/MM/YYYY');

/**
 * UTC instant of the given salon-local "YYYY-MM-DD" date at 00:00, and of the
 * next day, i.e. the [start, end) range of that salon day.
 */
export const salonDayRange = (date: string): { start: Date; end: Date } => ({
  start: toSalonDateTime(date, '00:00'),
  end: toSalonDateTime(dayjs.utc(date).add(1, 'day').format('YYYY-MM-DD'), '00:00'),
});

export type SalonTimeRange =
  | 'today'
  | 'this-week'
  | 'this-month'
  | 'last-month'
  | 'this-year'
  | 'last-year';

/** [start, end] of a salon-local period (weeks Mon-Sun), null = all time. */
export const salonRangeFor = (
  range: unknown,
  now: Date = new Date(),
): { start: Date; end: Date } | null => {
  const today = dayjs.utc(formatSalonDate(now));
  const endOfDay = (d: dayjs.Dayjs) =>
    new Date(salonDayRange(d.format('YYYY-MM-DD')).end.getTime() - 1);
  const startOfDay = (d: dayjs.Dayjs) =>
    salonDayRange(d.format('YYYY-MM-DD')).start;
  switch (range) {
    case 'today':
      return { start: startOfDay(today), end: endOfDay(today) };
    case 'this-week': {
      const monday = today.subtract((today.day() + 6) % 7, 'day');
      return {
        start: startOfDay(monday),
        end: endOfDay(monday.add(6, 'day')),
      };
    }
    case 'this-month':
      return {
        start: startOfDay(today.startOf('month')),
        end: endOfDay(today.endOf('month')),
      };
    case 'last-month': {
      const prev = today.startOf('month').subtract(1, 'month');
      return { start: startOfDay(prev), end: endOfDay(prev.endOf('month')) };
    }
    case 'this-year':
      return {
        start: startOfDay(today.startOf('year')),
        end: endOfDay(today.endOf('year')),
      };
    case 'last-year': {
      const prev = today.startOf('year').subtract(1, 'year');
      return { start: startOfDay(prev), end: endOfDay(prev.endOf('year')) };
    }
    default:
      return null;
  }
};

/** Current "HH:mm" in the salon's timezone. */
export const nowSalonTime = (): string => formatSalonTime(new Date());
