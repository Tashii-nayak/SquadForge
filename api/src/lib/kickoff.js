// Kickoff meeting helpers: turning a (day, slot) pair into words and into a calendar file.

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const SLOT_NAMES = ['morning', 'afternoon', 'evening'];
/** Local start hour of each slot. */
const SLOT_HOURS = [10, 15, 19];
const DURATION_MINUTES = 60;

export const slotLabel = ({ day, slot }) => `${DAY_NAMES[day]} ${SLOT_NAMES[slot]}`;

const pad = (n) => String(n).padStart(2, '0');

/** The next calendar date (strictly after `from`) that falls on `day` (0 = Monday). */
export function nextDateFor(day, from = new Date()) {
  const date = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const target = (day + 1) % 7; // JS: 0 = Sunday
  do date.setUTCDate(date.getUTCDate() + 1); while (date.getUTCDay() !== target);
  return date;
}

// Carriage returns are dropped: a bare CR in user text could otherwise start a new calendar line.
const escapeText = (text) => String(text).replace(/\r/g, '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');

export const toYmd = (date) => `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;

/**
 * An iCalendar file for the kickoff. Times are "floating" (no time zone), so the meeting shows at
 * the stated local hour for everyone, which is what students on one campus expect.
 * @param ymd the meeting date as YYYYMMDD. It is fixed when the kickoff is booked, so everyone who
 *            downloads the file gets the same day, whenever they download it.
 */
export function kickoffIcs({ uid, title, description, ymd, slot, now = new Date() }) {
  const start = SLOT_HOURS[slot];
  const endMinutes = start * 60 + DURATION_MINUTES;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Quorum//Kickoff//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}@quorum`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${ymd}T${pad(start)}0000`,
    `DTEND:${ymd}T${pad(Math.floor(endMinutes / 60))}${pad(endMinutes % 60)}00`,
    `SUMMARY:${escapeText(title)}`,
    `DESCRIPTION:${escapeText(description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
