// The day a box was dropped off, as the seller picks it. Marking a box
// gone stamps today; a box that left earlier (or was marked late) can be
// given the real day. Days are the seller's local calendar days, written
// "YYYY-MM-DD" the way a date field holds them.

const pad = (n: number) => String(n).padStart(2, "0");

// The local calendar day of a moment.
export function localDay(at: string | number | Date = new Date()): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A day can be picked if it is a real date and not after today.
export function validDropOffDay(day: string, now: Date = new Date()): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return localDay(d) === day && day <= localDay(now);
}

// The moment to store for a picked day: right now for today, noon for an
// earlier day — the middle of the day, so the date reads the same after a
// clock change or a small move in timezone.
export function dropOffAt(day: string, now: Date = new Date()): string {
  if (!validDropOffDay(day, now)) throw new Error(`"${day}" isn't a day a box could have left.`);
  if (day === localDay(now)) return now.toISOString();
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 12).toISOString();
}
