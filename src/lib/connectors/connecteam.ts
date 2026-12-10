/**
 * Connecteam connector — which crew are booked on each job.
 *
 * SPEC STATUS: verified against the live API (December 2026).
 *  - X-API-KEY header; shifts timestamps are epoch SECONDS.
 *  - Shifts endpoint: at most 92 days per request, paged by `offset`.
 *  - `notes` is an array. `statuses` holds per-person acceptance history.
 *  - Open shifts stay "open" after someone claims them; `openSpots` says how
 *    many places are still free.
 */

import { businessDayKey, type CrewAssignment } from '../domain';
import { extractRef } from '../matcher';
import type { PartialJob } from '../matcher';

export const API_SPEC = {
  baseUrl: 'https://api.connecteam.com',
  /** OAuth 2.0 client-credentials token endpoint (HTTP Basic: id + secret). */
  tokenPath: '/oauth/v1/token',
  endpoints: {
    schedulers: '/scheduler/v1/schedulers',
    shifts: (schedulerId: string) => `/scheduler/v1/schedulers/${schedulerId}/shifts`,
    users: '/users/v1/users',
  },
} as const;

// ---------------------------------------------------------------------------
// Authentication
//
// Two ways in, both Connecteam's own:
//  - OAuth 2.0 client credentials (CONNECTEAM_CLIENT_ID + _SECRET). Preferred:
//    API keys were moved to a higher plan in December 2026 and the existing
//    key was disabled. The app is created in Connecteam under Integration
//    Center → OAuth 2.0; tokens last about a day and are fetched as needed.
//  - A legacy API key (CONNECTEAM_API_KEY), sent as X-API-KEY.
// When both are set, OAuth wins.
// ---------------------------------------------------------------------------

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function oauthCredentials(): { id: string; secret: string } | null {
  const id = env('CONNECTEAM_CLIENT_ID');
  const secret = env('CONNECTEAM_CLIENT_SECRET');
  return id && secret ? { id, secret } : null;
}

/** Whether any Connecteam credential is set, OAuth or API key. */
export function hasConnecteamCredentials(): boolean {
  return oauthCredentials() !== null || env('CONNECTEAM_API_KEY') !== undefined;
}

interface CachedToken {
  /** Which credentials it belongs to, so a changed secret is never served a stale token. */
  owner: string;
  token: string;
  expiresAt: number;
}

let cachedToken: CachedToken | null = null;
let pendingToken: Promise<CachedToken> | null = null;

/** Renew this long before the stated expiry, so a request never races it. */
const TOKEN_MARGIN_MS = 5 * 60_000;

/** Connecteam's own explanation, when it gives one, is the useful part. */
function vendorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    for (const key of ['detail', 'message', 'error_description', 'error']) {
      const v = parsed[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return body.trim().slice(0, 200);
}

async function fetchToken(creds: { id: string; secret: string }): Promise<CachedToken> {
  const res = await fetch(`${API_SPEC.baseUrl}${API_SPEC.tokenPath}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
  });
  const body = await res.text().catch(() => '');
  if (!res.ok) {
    const why = vendorDetail(body);
    throw new Error(
      `Connecteam refused the OAuth client ID and secret (${res.status}${why ? `: ${why}` : ''}). ` +
        'Check both were copied in full from Integration Center → OAuth 2.0.',
    );
  }
  let parsed: { access_token?: unknown; expires_in?: unknown } = {};
  try {
    parsed = JSON.parse(body);
  } catch {
    // handled below
  }
  if (typeof parsed.access_token !== 'string' || !parsed.access_token) {
    throw new Error('Connecteam answered the token request without a token.');
  }
  const seconds =
    typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : 3600;
  return {
    owner: creds.id,
    token: parsed.access_token,
    expiresAt: Date.now() + seconds * 1000,
  };
}

/** A valid access token, fetched once and shared by concurrent requests. */
async function accessToken(creds: { id: string; secret: string }): Promise<string> {
  if (
    cachedToken &&
    cachedToken.owner === creds.id &&
    cachedToken.expiresAt - TOKEN_MARGIN_MS > Date.now()
  ) {
    return cachedToken.token;
  }
  if (!pendingToken) {
    pendingToken = fetchToken(creds)
      .then((t) => (cachedToken = t))
      .finally(() => {
        pendingToken = null;
      });
  }
  return (await pendingToken).token;
}

async function authHeaders(): Promise<Record<string, string>> {
  const creds = oauthCredentials();
  if (creds) return { Authorization: `Bearer ${await accessToken(creds)}` };
  const apiKey = env('CONNECTEAM_API_KEY');
  if (apiKey) return { 'X-API-KEY': apiKey };
  throw new Error(
    'Connecteam is not configured: add CONNECTEAM_CLIENT_ID and CONNECTEAM_CLIENT_SECRET.',
  );
}

/** For tests: forget any cached token. */
export function resetConnecteamTokenCache(): void {
  cachedToken = null;
  pendingToken = null;
}

export interface ConnecteamShift {
  id?: string | number;
  shiftId?: string | number;
  title?: string;
  startTime?: number | string;
  endTime?: number | string;
  isOpenShift?: boolean;
  /** Confirmed live: on open shifts, how many places are still unclaimed. */
  openSpots?: number;
  status?: string;
  /** Confirmed live: one entry per status change, per assigned person. */
  statuses?: {
    status?: string;
    assignedUserId?: string | number;
    creationTime?: number;
    updateTime?: number;
  }[];
  locationData?: { address?: string; name?: string; gps?: { address?: string } };
  jobId?: string;
  /**
   * Confirmed against the live API: this is an ARRAY, not the string the name
   * suggests. Typed loosely and flattened by `notesText` below, because the
   * entry shape is not documented and was empty in every live sample.
   */
  notes?: unknown;
  assignedUserIds?: (string | number)[];
  users?: { userId?: string | number; firstName?: string; lastName?: string; status?: string }[];
}

interface ConnecteamUser {
  userId?: string | number;
  id?: string | number;
  firstName?: string;
  lastName?: string;
}

/**
 * Normalise a Connecteam timestamp. The API's unit is unconfirmed, so this
 * handles seconds, milliseconds and ISO strings rather than assuming one and
 * silently producing dates in 1970 or the year 55000.
 */
function toIso(value: number | string | undefined): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (!Number.isFinite(value)) return undefined;
  // Below ~Nov 2286 in seconds; anything smaller is seconds, larger is ms.
  const ms = value < 10_000_000_000 ? value * 1000 : value;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

async function ctGet<T>(path: string, params?: Record<string, string>): Promise<T> {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  const url = `${API_SPEC.baseUrl}${path}${qs}`;
  const send = async () =>
    fetch(url, { headers: { ...(await authHeaders()), Accept: 'application/json' } });

  let res = await send();
  // A token can be revoked before its stated expiry. Fetch a fresh one once.
  if (res.status === 401 && oauthCredentials()) {
    cachedToken = null;
    res = await send();
  }

  if (res.status === 401 || res.status === 403) {
    const why = vendorDetail(await res.text().catch(() => ''));
    const how = oauthCredentials() ? 'OAuth app' : 'API key';
    throw new Error(
      `Connecteam rejected the ${how}${why ? ` ("${why}")` : ''}. ` +
        (how === 'OAuth app'
          ? 'Check the app still exists in Integration Center → OAuth 2.0 and has read access to the schedule and users.'
          : 'API keys now need a higher Connecteam plan; use an OAuth 2.0 app instead.'),
    );
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Connecteam request to ${path} failed (${res.status}). ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/** A scheduler as the setup page needs it: a name to recognise, an ID to copy. */
export interface SchedulerSummary {
  id: string;
  name: string;
}

/**
 * List the schedulers on the account, so the Setup page can show their IDs.
 *
 * This exists because `CONNECTEAM_SCHEDULER_ID` is not discoverable anywhere in
 * Connecteam's own web interface. Without this the only way to find it is the
 * `verify:connecteam` terminal script, which breaks the promise that nobody on
 * the team ever has to open a terminal.
 */
export async function listConnecteamSchedulers(): Promise<SchedulerSummary[]> {
  const data = await ctGet<{
    data?: { schedulers?: { id?: string | number; schedulerId?: string | number; name?: string }[] };
    schedulers?: { id?: string | number; schedulerId?: string | number; name?: string }[];
  }>(API_SPEC.endpoints.schedulers);

  // The documented shape is data.schedulers; accept a bare top-level array too,
  // since this connector's spec is not yet confirmed against the live API.
  const raw = data?.data?.schedulers ?? data?.schedulers ?? [];

  return raw
    .map((s) => {
      const id = s.id ?? s.schedulerId;
      return id == null ? null : { id: String(id), name: s.name ?? String(id) };
    })
    .filter((s): s is SchedulerSummary => s !== null);
}

export async function verifyConnecteam(): Promise<{ ok: true; detail: string }> {
  const schedulers = await listConnecteamSchedulers();
  return {
    ok: true,
    detail:
      schedulers.length > 0
        ? `Connected. Schedulers found: ${schedulers.map((s) => `${s.name} (${s.id})`).join(', ')}`
        : 'Connected, but no schedulers were returned.',
  };
}

/**
 * The longest span Connecteam will accept on the shifts endpoint.
 *
 * Confirmed against the live API, which answers a wider request with
 * HTTP 400 and "Date range cannot be more than 92 days". The dashboard asks
 * for 150 days (30 back, 120 ahead), so a single call always failed and crew
 * never loaded at all. 90 leaves a margin in case the limit is measured
 * slightly differently at their end.
 */
export const MAX_WINDOW_DAYS = 90;

/** Only a genuine string, so a surprising API shape cannot crash a caller. */
function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/**
 * Flatten whatever `notes` turns out to be into searchable text.
 *
 * Live responses give an array; the entries were empty in every sample, so
 * both plain strings and objects carrying a text-ish field are handled rather
 * than guessing one and being wrong.
 */
export function notesText(notes: unknown): string | undefined {
  const parts: string[] = [];
  const visit = (v: unknown, depth = 0): void => {
    if (depth > 3 || v == null) return;
    if (typeof v === 'string') {
      if (v.trim()) parts.push(v);
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    if (typeof v === 'object') {
      for (const key of ['text', 'note', 'body', 'content', 'value']) {
        const inner = (v as Record<string, unknown>)[key];
        if (typeof inner === 'string' && inner.trim()) parts.push(inner);
      }
    }
  };
  visit(notes);
  return parts.length ? parts.join(' ') : undefined;
}

/** Split a span into consecutive windows no longer than the API allows. */
export function splitIntoWindows(
  from: Date,
  to: Date,
  maxDays = MAX_WINDOW_DAYS,
): { from: Date; to: Date }[] {
  const span = maxDays * 86_400_000;
  if (!(to.getTime() > from.getTime())) return [{ from, to }];

  const windows: { from: Date; to: Date }[] = [];
  let cursor = from.getTime();
  while (cursor < to.getTime()) {
    const end = Math.min(cursor + span, to.getTime());
    windows.push({ from: new Date(cursor), to: new Date(end) });
    cursor = end;
  }
  return windows;
}

/**
 * Shift statuses that mean the person is definitely working it.
 *
 * Confirmed against the live API: each shift carries a `statuses` history,
 * one entry per change, keyed by `assignedUserId`. Values seen live are
 * accepted, claimed, claim_requested, unclaim_requested, rejected and reset.
 * Matched by exact value, never by substring: "unclaim_requested" contains
 * "claim".
 */
const CONFIRMED_STATUSES = new Set(['accepted', 'claimed']);

/**
 * Has this person confirmed this shift?
 *
 * Their LATEST status entry decides. A person with no entry at all was put on
 * the shift directly by a manager, which in Connecteam is a booking in its own
 * right, so that counts as confirmed. Anything else (a claim still awaiting a
 * manager, an unclaim request, a rejection) is booked but not yet settled.
 */
export function crewConfirmed(shift: ConnecteamShift, userId: string): boolean {
  const mine = (Array.isArray(shift.statuses) ? shift.statuses : []).filter(
    (s) => s && String(s.assignedUserId ?? '') === userId,
  );
  if (mine.length === 0) return true;
  const latest = mine.reduce((a, b) =>
    (Number(b.updateTime ?? b.creationTime) || 0) >= (Number(a.updateTime ?? a.creationTime) || 0)
      ? b
      : a,
  );
  return CONFIRMED_STATUSES.has(String(latest.status ?? '').toLowerCase());
}

/**
 * How many people this shift still needs.
 *
 * In Connecteam an "open shift" is one staff can claim. Once claimed it
 * STAYS an open shift, with the person in `assignedUserIds` and `openSpots`
 * at 0. Live data had 43 of 54 open shifts already filled this way. Treating
 * every open shift as a gap (as this connector first did) hid most of the
 * crew and reported shortfalls that did not exist.
 */
export function shiftGaps(shift: ConnecteamShift): number {
  const assigned = Array.isArray(shift.assignedUserIds) ? shift.assignedUserIds.length : 0;
  if (shift.isOpenShift) {
    if (typeof shift.openSpots === 'number' && Number.isFinite(shift.openSpots)) {
      return Math.max(0, shift.openSpots);
    }
    return assigned > 0 ? 0 : 1;
  }
  return assigned > 0 ? 0 : 1;
}

/**
 * Fold individual shifts into one PartialJob per shift title per NZ day.
 * Connecteam models shifts, not jobs, so several crew on the same event arrive
 * as separate shift records.
 */
export function shiftsToPartials(
  shifts: ConnecteamShift[],
  userNames: Map<string, string> = new Map(),
): PartialJob[] {
  const groups = new Map<string, ConnecteamShift[]>();
  for (const shift of shifts) {
    const start = toIso(shift.startTime);
    // Grouped by the business day. Grouping by the UTC date split morning NZ
    // shifts from afternoon ones on the same event.
    const dayKey = start ? businessDayKey(start) : 'undated';
    const key = `${(asString(shift.title) ?? 'untitled').toLowerCase().trim()}|${dayKey}`;
    const existing = groups.get(key);
    if (existing) existing.push(shift);
    else groups.set(key, [shift]);
  }

  const partials: PartialJob[] = [];
  for (const [key, group] of groups) {
    group.sort((a, b) => (toIso(a.startTime) ?? '').localeCompare(toIso(b.startTime) ?? ''));
    const first = group[0];
    const crew: CrewAssignment[] = [];
    const seenCrew = new Set<string>();

    for (const shift of group) {
      const embedded = Array.isArray(shift.users) ? shift.users : [];
      const people: { id: string; name?: string; status?: string }[] = embedded.length
        ? embedded.map((u) => ({
            id: String(u.userId ?? ''),
            name: [u.firstName, u.lastName].filter(Boolean).join(' ') || undefined,
            status: u.status,
          }))
        : (Array.isArray(shift.assignedUserIds) ? shift.assignedUserIds : []).map((id) => ({
            id: String(id),
          }));

      for (const p of people) {
        if (!p.id) continue;
        // One person on two shifts of the same job (e.g. set-up and pack-down)
        // is one crew member, not two.
        if (seenCrew.has(p.id)) continue;
        seenCrew.add(p.id);
        crew.push({
          id: p.id,
          name: p.name ?? userNames.get(p.id) ?? `Crew ${p.id}`,
          shiftStart: toIso(shift.startTime),
          shiftEnd: toIso(shift.endTime),
          confirmed: p.status
            ? CONFIRMED_STATUSES.has(p.status.toLowerCase())
            : crewConfirmed(shift, p.id),
          source: 'connecteam',
        });
      }
    }

    const gaps = group.reduce((sum, s) => sum + shiftGaps(s), 0);
    const starts = group.map((s) => toIso(s.startTime)).filter((v): v is string => !!v);
    const ends = group.map((s) => toIso(s.endTime)).filter((v): v is string => !!v);

    partials.push({
      system: 'connecteam',
      externalId: String(first.id ?? first.shiftId ?? key),
      lastActivityAt: toIso(first.startTime),
      ref:
        extractRef(first.title) ??
        group.map((s) => extractRef(notesText(s.notes))).find(Boolean) ??
        undefined,
      clientName:
        (asString(first.title) ?? 'Untitled shift').replace(/\bRF[-\s]?\d{3,}\b/i, '').trim() ||
        'Untitled shift',
      eventStart: starts.sort()[0],
      eventEnd: ends.sort().at(-1),
      venue:
        asString(first.locationData?.address) ??
        asString(first.locationData?.gps?.address) ??
        asString(first.locationData?.name),
      crew: crew.length ? crew : undefined,
      crewRequired: crew.length + gaps || undefined,
    });
  }

  return partials;
}

/** Fetch every page of shifts in one window. The API pages by offset. */
async function fetchShiftWindow(
  schedulerId: string,
  from: Date,
  to: Date,
): Promise<ConnecteamShift[]> {
  const PAGE = 100;
  const out: ConnecteamShift[] = [];
  for (let offset = 0; offset < 5000; offset += PAGE) {
    const page = await ctGet<{ data?: { shifts?: ConnecteamShift[] } }>(
      API_SPEC.endpoints.shifts(schedulerId),
      {
        startTime: String(Math.floor(from.getTime() / 1000)),
        endTime: String(Math.floor(to.getTime() / 1000)),
        limit: String(PAGE),
        offset: String(offset),
      },
    );
    const shifts = Array.isArray(page?.data?.shifts) ? page.data.shifts : [];
    out.push(...shifts);
    if (shifts.length < PAGE) break;
  }
  return out;
}

/** Fetch shifts in a window and fold them into jobs. */
export async function fetchConnecteamJobs(from: Date, to: Date): Promise<PartialJob[]> {
  const schedulerId = process.env.CONNECTEAM_SCHEDULER_ID;
  if (!schedulerId) {
    throw new Error('Connecteam is not configured: CONNECTEAM_SCHEDULER_ID is missing.');
  }

  const [shiftChunks, userPayload] = await Promise.all([
    Promise.all(splitIntoWindows(from, to).map((w) => fetchShiftWindow(schedulerId, w.from, w.to))),
    ctGet<{ data?: { users?: ConnecteamUser[] } }>(API_SPEC.endpoints.users, {
      limit: '500',
    }).catch(() => ({ data: { users: [] as ConnecteamUser[] } })),
  ]);

  const userNames = new Map<string, string>();
  for (const u of userPayload?.data?.users ?? []) {
    const id = String(u.userId ?? u.id ?? '');
    if (id) userNames.set(id, [u.firstName, u.lastName].filter(Boolean).join(' ') || id);
  }

  // De-duplicate across windows: a shift on a boundary can come back twice.
  const seen = new Set<string>();
  const shifts: ConnecteamShift[] = [];
  for (const chunk of shiftChunks) {
    for (const s of chunk) {
      const id = String(s.id ?? s.shiftId ?? `${s.title}|${s.startTime}|${s.endTime}`);
      if (seen.has(id)) continue;
      seen.add(id);
      shifts.push(s);
    }
  }

  return shiftsToPartials(shifts, userNames);
}
