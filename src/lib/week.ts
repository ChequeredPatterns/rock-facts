/**
 * Week view layout: which jobs land on which day, where on the day's
 * timeline each one sits, and how overlapping jobs share a column.
 *
 * Pure functions over day keys (YYYY-MM-DD in Auckland time) so the page
 * stays a thin renderer and the fiddly parts are testable.
 */

import { BUSINESS_TZ, businessDayKey, type Job } from './domain';

const DAY_MINUTES = 24 * 60;
/** A job with a start but no end is drawn this long. */
const DEFAULT_DURATION = 60;
/** Blocks shorter than this still need room for a title; used for overlap. */
const MIN_VISUAL_MINUTES = 50;

const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function keyToUtc(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(key: string, n: number): string {
  const d = keyToUtc(key);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday on or before a day key. */
export function mondayOf(key: string): string {
  const dow = keyToUtc(key).getUTCDay(); // 0 = Sunday
  return addDays(key, dow === 0 ? -6 : 1 - dow);
}

/**
 * The Monday of the requested week. Falls back to this week (in Auckland)
 * for anything that is not a real date, so a mangled link still shows a page.
 */
export function resolveWeekStart(requested: string | undefined, now: Date): string {
  if (requested && KEY_RE.test(requested)) {
    const d = keyToUtc(requested);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === requested) {
      return mondayOf(requested);
    }
  }
  return mondayOf(businessDayKey(now.toISOString()));
}

export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Minutes since midnight, on the Auckland wall clock. */
export function localMinutes(iso: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return (get('hour') % 24) * 60 + get('minute');
}

export interface DaySegment {
  job: Job;
  /** Minutes since local midnight, clipped to this day. */
  start: number;
  end: number;
  /** Shown in the all-day strip rather than on the hour grid. */
  allDay: boolean;
  /** The job began on an earlier day / runs on past this one. */
  continuesBefore: boolean;
  continuesAfter: boolean;
  /** Filled by `layoutLanes`: which column, out of how many, spanning how many. */
  lane: number;
  lanes: number;
  span: number;
}

/** The part of a job that falls on one day, or null if none does. */
export function segmentForDay(job: Job, day: string): DaySegment | null {
  if (!job.eventStart) return null;
  const startKey = businessDayKey(job.eventStart);
  const startMin = localMinutes(job.eventStart);

  let endKey = startKey;
  let endMin = Math.min(startMin + DEFAULT_DURATION, DAY_MINUTES);
  if (job.eventEnd && new Date(job.eventEnd).getTime() > new Date(job.eventStart).getTime()) {
    endKey = businessDayKey(job.eventEnd);
    endMin = localMinutes(job.eventEnd);
    // Ending exactly at midnight means the job finished the day before.
    if (endMin === 0 && endKey > startKey) {
      endKey = addDays(endKey, -1);
      endMin = DAY_MINUTES;
    }
  }

  if (day < startKey || day > endKey) return null;

  const start = day === startKey ? startMin : 0;
  const end = day === endKey ? endMin : DAY_MINUTES;
  const dateOnly = !job.eventEnd && startMin === 0;
  const totalMinutes = job.eventEnd
    ? (new Date(job.eventEnd).getTime() - new Date(job.eventStart).getTime()) / 60_000
    : 0;
  return {
    job,
    start,
    end: Math.max(end, start + 15),
    // A date with no time, a job lasting a day or more (a multi-day hire), or
    // a day the job fills entirely reads better as a banner across the top
    // than as a block that swallows the whole column.
    allDay: dateOnly || totalMinutes >= 20 * 60 || end - start >= 20 * 60,
    continuesBefore: day > startKey,
    continuesAfter: day < endKey,
    lane: 0,
    lanes: 1,
    span: 1,
  };
}

/**
 * Side-by-side columns for overlapping blocks, like a calendar app: each
 * cluster of mutually overlapping blocks splits the day's width evenly.
 */
export function layoutLanes(segments: DaySegment[]): DaySegment[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start || b.end - a.end);
  const visualEnd = (s: DaySegment) => Math.max(s.end, s.start + MIN_VISUAL_MINUTES);

  let cluster: DaySegment[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;

  const overlaps = (a: DaySegment, b: DaySegment) =>
    a.start < visualEnd(b) && b.start < visualEnd(a);

  const close = () => {
    const lanes = laneEnds.length;
    for (const s of cluster) {
      s.lanes = lanes;
      // Widen into lanes to the right that are free for this block's whole
      // time, so a block only gets narrow where it actually has to.
      s.span = 1;
      for (let l = s.lane + 1; l < lanes; l++) {
        if (cluster.some((o) => o.lane === l && overlaps(o, s))) break;
        s.span++;
      }
    }
    cluster = [];
    laneEnds = [];
  };

  for (const seg of sorted) {
    if (seg.start >= clusterEnd && cluster.length) close();
    let lane = laneEnds.findIndex((end) => end <= seg.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = visualEnd(seg);
    seg.lane = lane;
    cluster.push(seg);
    clusterEnd = Math.max(clusterEnd, visualEnd(seg));
  }
  if (cluster.length) close();
  return sorted;
}

/**
 * The hours the grid shows: 7am to 10pm, widened to fit anything earlier or
 * later that week, so an early bump-in or a late pack-down is never cut off.
 * The after-midnight tail of a late job does not count: it would drag the
 * grid back to midnight for the sake of one sliver (`placeDay` moves those
 * tails to the all-day strip instead).
 */
export function hourRange(segments: DaySegment[]): { from: number; to: number } {
  let from = 7;
  let to = 22;
  for (const s of segments) {
    if (s.allDay || s.continuesBefore) continue;
    from = Math.min(from, Math.floor(s.start / 60));
    to = Math.max(to, Math.ceil(s.end / 60));
  }
  return { from: Math.max(0, from), to: Math.min(24, to) };
}

/**
 * Everything the page needs for a week: per day, the all-day banners and
 * the laid-out timed blocks, plus the shared hour range.
 */
export function placeWeek(
  jobs: Job[],
  days: string[],
): {
  range: { from: number; to: number };
  days: { day: string; allDay: DaySegment[]; timed: DaySegment[] }[];
} {
  const raw = days.map((day) => {
    const segs = jobs.map((j) => segmentForDay(j, day)).filter((s): s is DaySegment => !!s);
    return { day, allDay: segs.filter((s) => s.allDay), timed: segs.filter((s) => !s.allDay) };
  });
  const range = hourRange(raw.flatMap((d) => d.timed));
  const fromMin = range.from * 60;

  return {
    range,
    days: raw.map(({ day, allDay, timed }) => {
      // Anything wholly before the first hour shown goes to the banner strip.
      const early = timed.filter((s) => s.end <= fromMin);
      const visible = timed
        .filter((s) => s.end > fromMin)
        .map((s) => (s.start < fromMin ? { ...s, start: fromMin } : s));
      return { day, allDay: [...allDay, ...early], timed: layoutLanes(visible) };
    }),
  };
}

export function formatMinutes(min: number): string {
  if (min >= DAY_MINUTES) return '24:00';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
