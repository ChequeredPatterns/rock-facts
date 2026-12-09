/**
 * WEEK — the main screen.
 *
 * One page per week: seven days side by side, each a timeline running down
 * the page, so "what's on, when, and is it crewed" reads in one look.
 * Clicking a job opens its full details in place (native popover, no JS).
 */

import { JobRow } from '@/components/JobRow';
import { getDashboard } from '@/lib/data';
import { countBySeverity } from '@/lib/actions';
import {
  BUSINESS_TZ,
  businessDayKey,
  COMMITTED_STATUSES,
  confirmedCrewCount,
  crewShortfall,
  JOB_STATUS_LABELS,
  type Job,
} from '@/lib/domain';
import {
  addDays,
  formatMinutes,
  localMinutes,
  placeWeek,
  resolveWeekStart,
  weekDays,
  type DaySegment,
} from '@/lib/week';

export const dynamic = 'force-dynamic';

/** A DOM id for a job's details popover. Vendor ids can contain anything. */
function popId(job: Job): string {
  return `job-${job.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function blockClass(job: Job): string {
  if (COMMITTED_STATUSES.includes(job.status)) return 'blk is-committed';
  if (job.status === 'not_accepted') return 'blk is-lost';
  if (job.status === 'unknown') return 'blk is-unknown';
  return 'blk is-pipeline';
}

function crewLabel(job: Job): string | null {
  if (job.crewRequired == null && job.crew.length === 0) return null;
  const confirmed = confirmedCrewCount(job);
  return job.crewRequired ? `${confirmed}/${job.crewRequired} crew` : `${confirmed} crew`;
}

function fmtKey(key: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-NZ', { timeZone: 'UTC', ...opts }).format(
    new Date(`${key}T00:00:00Z`),
  );
}

/** ISO week number, for the big heading. */
function isoWeek(monday: string): number {
  // The week's Thursday decides which year it belongs to; its day of that
  // year then gives the week number directly.
  const thu = new Date(`${addDays(monday, 3)}T00:00:00Z`);
  const jan1 = Date.UTC(thu.getUTCFullYear(), 0, 1);
  return Math.floor((thu.getTime() - jan1) / 86_400_000 / 7) + 1;
}

function Block({ seg, range }: { seg: DaySegment; range: { from: number; to: number } }) {
  const span = (range.to - range.from) * 60;
  const top = ((seg.start - range.from * 60) / span) * 100;
  const height = (Math.max(seg.end - seg.start, 30) / span) * 100;
  const lane = 100 / seg.lanes;
  const short = crewShortfall(seg.job);
  const crew = crewLabel(seg.job);
  const pop = popId(seg.job);
  const time = seg.continuesBefore
    ? `← until ${formatMinutes(seg.end)}`
    : `${formatMinutes(seg.start)}–${formatMinutes(seg.end)}${seg.continuesAfter ? ' →' : ''}`;

  return (
    <button
      type="button"
      className={[
        blockClass(seg.job),
        short > 0 ? 'has-gap' : '',
        // Four or more side by side: too thin for lines of text, so the
        // title runs down the block instead of one letter per line.
        seg.span / seg.lanes <= 0.25 ? 'is-narrow' : '',
      ].join(' ')}
      popoverTarget={pop}
      style={{
        top: `${top}%`,
        height: `${height}%`,
        left: `calc(${seg.lane * lane}% + 3px)`,
        width: `calc(${seg.span * lane}% - 6px)`,
      }}
      title={`${seg.job.clientName} · ${time}`}
    >
      <span className="blk-time">{time}</span>
      <span className="blk-title">{seg.job.clientName}</span>
      {crew ? (
        <span className={short > 0 ? 'blk-crew gap' : 'blk-crew'}>
          {crew}
          {short > 0 ? ` · ${short} short` : ''}
        </span>
      ) : null}
    </button>
  );
}

export default async function WeekPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const { week } = await searchParams;
  const data = await getDashboard();
  const now = new Date(data.fetchedAt);
  const todayKey = businessDayKey(now.toISOString());
  const monday = resolveWeekStart(week, now);
  const days = weekDays(monday);
  const thisMonday = resolveWeekStart(undefined, now);

  const { range, days: perDay } = placeWeek(data.jobs, days);
  const hours = Array.from({ length: range.to - range.from }, (_, i) => range.from + i);

  // One entry per job this week, for the popovers and the rail figures.
  const weekJobs = new Map<string, Job>();
  for (const d of perDay) for (const s of [...d.allDay, ...d.timed]) weekJobs.set(s.job.id, s.job);
  const jobs = [...weekJobs.values()];
  const crewBooked = jobs.reduce((n, j) => n + j.crew.length, 0);
  const crewGaps = jobs.reduce((n, j) => n + crewShortfall(j), 0);
  const severity = countBySeverity(data.actions);
  const undated = data.jobs.filter((j) => !j.eventStart).length;
  const brokenSystems = data.health.filter((h) => h.configured && !h.ok);

  const nowMinutes = localMinutes(now.toISOString());
  const nowTop =
    nowMinutes >= range.from * 60 && nowMinutes <= range.to * 60
      ? ((nowMinutes - range.from * 60) / ((range.to - range.from) * 60)) * 100
      : null;

  const rangeLabel = `${fmtKey(days[0], { day: 'numeric', month: 'short' })} – ${fmtKey(days[6], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })}`;

  return (
    <div className="week-wrap">
      <aside className="rail">
        <div className="rail-cell rail-title">
          <p className="eyebrow">Week {isoWeek(monday)}</p>
          <h1>{rangeLabel}</h1>
          <nav className="week-nav" aria-label="Change week">
            <a className="circle" href={`/?week=${addDays(monday, -7)}`} aria-label="Previous week">
              ←
            </a>
            <a
              className={monday === thisMonday ? 'pill is-current' : 'pill'}
              href="/"
              aria-current={monday === thisMonday ? 'page' : undefined}
            >
              This week
            </a>
            <a className="circle" href={`/?week=${addDays(monday, 7)}`} aria-label="Next week">
              →
            </a>
          </nav>
        </div>

        <div className="rail-cell figure">
          <span className="num">{jobs.length}</span>
          <span className="cap">jobs this week</span>
        </div>
        <div className="rail-cell figure">
          <span className="num">{crewBooked}</span>
          <span className="cap">crew booked</span>
        </div>
        <div className="rail-cell figure">
          <span className={crewGaps > 0 ? 'num signal' : 'num'}>{crewGaps}</span>
          <span className="cap">crew places unfilled</span>
        </div>
        <div className="rail-cell figure">
          <a className={severity.urgent > 0 ? 'num signal' : 'num'} href="/actions">
            {severity.urgent}
          </a>
          <span className="cap">urgent actions</span>
        </div>

        <div className="rail-cell legend">
          <span>
            <i className="key is-committed" /> Accepted
          </span>
          <span>
            <i className="key is-pipeline" /> Enquiry or quote
          </span>
          <span>
            <i className="key is-unknown" /> Shift only, not in pipeline
          </span>
          <span>
            <i className="key gap" /> Crew short
          </span>
        </div>

        {undated > 0 ? (
          <p className="rail-note">
            {undated} pipeline job{undated === 1 ? '' : 's'} with no event date yet aren&apos;t
            shown on the calendar.
          </p>
        ) : null}
        <p className="rail-note">
          Times in {BUSINESS_TZ.replace('_', ' ')}. Updated{' '}
          {new Intl.DateTimeFormat('en-NZ', {
            timeZone: BUSINESS_TZ,
            hour: 'numeric',
            minute: '2-digit',
          }).format(now)}
          .
        </p>
      </aside>

      <section className="week">
        {data.isSample || brokenSystems.length > 0 ? (
          <div className="week-banners">
            {data.isSample ? (
              <div className="banner sample">
                <strong>Sample data</strong>
                <p>
                  Nothing is connected yet, so these jobs are invented. See{' '}
                  <a className="plain" href="/setup">Setup</a>.
                </p>
              </div>
            ) : null}
            {brokenSystems.length > 0 ? (
              <div className="banner problem">
                <strong>{brokenSystems.length} system(s) not responding</strong>
                <p>
                  {brokenSystems.map((h) => h.system).join(', ')} could not be reached, so this
                  week may be incomplete. See <a className="plain" href="/setup">Setup</a>.
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="week-scroll">
          <div className="week-grid" style={{ ['--hours' as string]: hours.length }}>
            {/* Header row */}
            <div className="corner" />
            {perDay.map(({ day }) => (
              <div
                key={day}
                className={[
                  'col-head',
                  day === todayKey ? 'is-today' : '',
                  day < todayKey ? 'is-past' : '',
                ].join(' ')}
              >
                <span className="dow">{fmtKey(day, { weekday: 'short' })}</span>
                <span className="dnum">{fmtKey(day, { day: '2-digit' })}</span>
              </div>
            ))}

            {/* All-day strip */}
            <div className="corner allday-label">All day</div>
            {perDay.map(({ day, allDay }) => (
              <div key={day} className={day < todayKey ? 'allday is-past' : 'allday'}>
                {allDay.map((s) => (
                  <button
                    key={s.job.id}
                    type="button"
                    className={`${blockClass(s.job)} banner-blk`}
                    popoverTarget={popId(s.job)}
                    title={s.job.clientName}
                  >
                    {s.continuesBefore ? '← ' : ''}
                    {s.job.clientName}
                    {s.continuesAfter ? ' →' : ''}
                  </button>
                ))}
              </div>
            ))}

            {/* Hour gutter */}
            <div className="gutter">
              {hours.map((h) => (
                <span key={h} style={{ top: `${((h - range.from) / hours.length) * 100}%` }}>
                  {String(h).padStart(2, '0')}
                </span>
              ))}
            </div>

            {/* Day timelines */}
            {perDay.map(({ day, timed }) => (
              <div
                key={day}
                className={[
                  'col',
                  day === todayKey ? 'is-today' : '',
                  day < todayKey ? 'is-past' : '',
                ].join(' ')}
              >
                {timed.map((s) => (
                  <Block key={s.job.id} seg={s} range={range} />
                ))}
                {day === todayKey && nowTop !== null ? (
                  <span className="now" style={{ top: `${nowTop}%` }} aria-label="Now" />
                ) : null}
              </div>
            ))}
          </div>
        </div>

        {jobs.length === 0 ? (
          <p className="week-empty">Nothing booked this week in the connected systems.</p>
        ) : null}
      </section>

      {/* Job details, opened by clicking a block. */}
      {jobs.map((job) => (
        <div
          key={job.id}
          id={popId(job)}
          popover="auto"
          className="job-pop"
        >
          <div className="job-pop-head">
            <span className="eyebrow">{JOB_STATUS_LABELS[job.status]}</span>
            <button
              type="button"
              className="circle"
              popoverTarget={popId(job)}
              popoverTargetAction="hide"
              aria-label="Close"
            >
              ×
            </button>
          </div>
          <JobRow job={job} />
        </div>
      ))}
    </div>
  );
}
