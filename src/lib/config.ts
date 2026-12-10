/**
 * Configuration and connection state.
 *
 * Every credential is read from environment variables, which on Netlify are
 * entered through a web form — nobody on the team ever edits a file or runs a
 * terminal. Nothing here is exposed to the browser: all values are read in
 * server-side code only, and the UI receives connection *status*, never keys.
 */

import type { SystemId } from './domain';

export interface SystemConfig {
  id: SystemId;
  label: string;
  /** Env vars this system needs before it can be used. */
  requiredEnv: string[];
  /**
   * Interchangeable credential sets: one of these must be complete as well.
   * The first is the one recommended to people setting it up.
   */
  credentialSets?: string[][];
  /** Plain-English note shown on the setup page when not configured. */
  setupHint: string;
  /**
   * Whether this connector's request format has been verified against the
   * vendor's live API docs. See README — the build environment could not
   * reach three of the four vendors' documentation.
   */
  specVerified: boolean;
}

export const SYSTEMS: SystemConfig[] = [
  {
    id: 'calendar',
    label: 'Google Calendar',
    requiredEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'],
    setupHint:
      'Needs a one-off Google sign-in to grant read access to your calendars. This is the single step that requires the account owner.',
    specVerified: true,
  },
  {
    id: 'gmail',
    label: 'Gmail',
    requiredEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'],
    setupHint:
      'Uses the same Google sign-in as Calendar — no extra step if Calendar is already connected.',
    specVerified: true,
  },
  {
    id: 'streak',
    label: 'Streak',
    requiredEnv: ['STREAK_API_KEY', 'STREAK_PIPELINE_KEY'],
    setupHint:
      'Get the API key from Gmail → Streak → Integrations → API Key. The pipeline key is read automatically once the API key works.',
    specVerified: true,
  },
  {
    id: 'connecteam',
    label: 'Connecteam',
    requiredEnv: ['CONNECTEAM_SCHEDULER_ID'],
    credentialSets: [
      ['CONNECTEAM_CLIENT_ID', 'CONNECTEAM_CLIENT_SECRET'],
      ['CONNECTEAM_API_KEY'],
    ],
    setupHint:
      'The account owner creates an app under Settings → Integration Center → OAuth 2.0 with read access to the schedule and users, then copies its Client ID and Client secret. (Older accounts may use an API key instead.)',
    specVerified: true,
  },
  {
    id: 'onrent',
    label: 'On Rent Events',
    requiredEnv: ['ONRENT_API_KEY', 'ONRENT_SUBDOMAIN'],
    setupHint:
      'On Rent Events runs on Current RMS. The API key comes from System Setup → Integrations → API, and the subdomain is the first part of your Current RMS web address. Note that Current RMS keys cannot be made read-only, so keep this one secret.',
    specVerified: true,
  },
];

function isSet(key: string): boolean {
  const v = process.env[key];
  return typeof v === 'string' && v.trim().length > 0;
}

export function isConfigured(system: SystemId): boolean {
  const cfg = SYSTEMS.find((s) => s.id === system);
  if (!cfg) return false;
  const sets = cfg.credentialSets;
  return (
    cfg.requiredEnv.every(isSet) &&
    (!sets || sets.length === 0 || sets.some((set) => set.every(isSet)))
  );
}

export function missingEnv(system: SystemId): string[] {
  const cfg = SYSTEMS.find((s) => s.id === system);
  if (!cfg) return [];
  const missing = cfg.requiredEnv.filter((key) => !isSet(key));
  const sets = cfg.credentialSets;
  if (sets?.length && !sets.some((set) => set.every(isSet))) {
    // Point people at the recommended set, not every alternative at once.
    missing.push(...sets[0].filter((key) => !isSet(key)));
  }
  return missing;
}

/** True when no system at all is connected, so the UI can offer sample data. */
export function anySystemConfigured(): boolean {
  return SYSTEMS.some((s) => isConfigured(s.id));
}

/**
 * Sample-data mode. Lets the team see and critique the whole interface before
 * any credentials exist. Explicitly labelled in the UI so sample figures can
 * never be mistaken for real ones.
 */
export function useSampleData(): boolean {
  if (process.env.ROCK_FACTORY_SAMPLE_DATA === 'true') return true;
  if (process.env.ROCK_FACTORY_SAMPLE_DATA === 'false') return false;
  return !anySystemConfigured();
}
