import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crewConfirmed,
  shiftGaps,
  shiftsToPartials,
  type ConnecteamShift,
} from '../src/lib/connectors/connecteam';

// Shapes below mirror the live API: epoch seconds, numeric user ids,
// a statuses history, and open shifts that keep isOpenShift once claimed.
// 21:00 UTC on 11 Dec = 10am 12 Dec in Auckland (NZDT, +13).
const T0 = Date.UTC(2026, 11, 11, 21) / 1000;

function shift(over: Partial<ConnecteamShift>): ConnecteamShift {
  return {
    id: Math.random().toString(36).slice(2),
    title: 'Garden Party',
    startTime: T0,
    endTime: T0 + 6 * 3600,
    isOpenShift: false,
    assignedUserIds: [],
    statuses: [],
    ...over,
  };
}

test('a claimed open shift counts its person as crew, not as a gap', () => {
  const claimed = shift({ isOpenShift: true, openSpots: 0, assignedUserIds: [101] });
  assert.equal(shiftGaps(claimed), 0);
  const [job] = shiftsToPartials([claimed]);
  assert.equal(job.crew?.length, 1);
  assert.equal(job.crewRequired, 1);
});

test('an unclaimed open shift is a gap', () => {
  assert.equal(shiftGaps(shift({ isOpenShift: true, openSpots: 1 })), 1);
  assert.equal(shiftGaps(shift({ isOpenShift: true, openSpots: 3 })), 3);
  // openSpots missing: fall back to whether anyone is on it.
  assert.equal(shiftGaps(shift({ isOpenShift: true })), 1);
});

test('a normal shift with nobody on it is a gap; with someone, it is not', () => {
  assert.equal(shiftGaps(shift({})), 1);
  assert.equal(shiftGaps(shift({ assignedUserIds: [7] })), 0);
});

test('crew and gaps add up across the shifts of one job', () => {
  const jobs = shiftsToPartials([
    shift({ assignedUserIds: [1] }),
    shift({ isOpenShift: true, openSpots: 0, assignedUserIds: [2] }),
    shift({ isOpenShift: true, openSpots: 1 }),
  ]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].crew?.length, 2);
  assert.equal(jobs[0].crewRequired, 3);
});

test('shifts are grouped by Auckland day, not UTC day', () => {
  // 10am and 1pm Auckland on the same day fall on different UTC dates
  // (21:00 on the 11th and 00:00 on the 12th).
  const jobs = shiftsToPartials([
    shift({ assignedUserIds: [1] }),
    shift({ startTime: T0 + 3 * 3600, endTime: T0 + 9 * 3600, assignedUserIds: [2] }),
  ]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].eventStart, new Date(T0 * 1000).toISOString());
  assert.equal(jobs[0].eventEnd, new Date((T0 + 9 * 3600) * 1000).toISOString());
});

test('the same person on two shifts of one job is one crew member', () => {
  const jobs = shiftsToPartials([
    shift({ assignedUserIds: [5] }),
    shift({ startTime: T0 + 7 * 3600, endTime: T0 + 8 * 3600, assignedUserIds: [5] }),
  ]);
  assert.equal(jobs[0].crew?.length, 1);
});

test('the latest status decides confirmation; exact values only', () => {
  const s = (status: string, t: number) => ({ status, assignedUserId: 9, updateTime: t });
  // No history: placed by a manager, so booked.
  assert.equal(crewConfirmed(shift({}), '9'), true);
  assert.equal(crewConfirmed(shift({ statuses: [s('accepted', 1)] }), '9'), true);
  assert.equal(crewConfirmed(shift({ statuses: [s('claimed', 1)] }), '9'), true);
  // Negative cases: "unclaim_requested" and "claim_requested" contain "claim".
  assert.equal(crewConfirmed(shift({ statuses: [s('claim_requested', 1)] }), '9'), false);
  assert.equal(crewConfirmed(shift({ statuses: [s('unclaim_requested', 1)] }), '9'), false);
  assert.equal(crewConfirmed(shift({ statuses: [s('rejected', 1)] }), '9'), false);
  // Order in the array does not matter; the newest entry wins.
  assert.equal(
    crewConfirmed(shift({ statuses: [s('accepted', 5), s('claim_requested', 2)] }), '9'),
    true,
  );
  assert.equal(
    crewConfirmed(shift({ statuses: [s('accepted', 2), s('unclaim_requested', 5)] }), '9'),
    false,
  );
  // Another person's status is ignored.
  assert.equal(
    crewConfirmed(shift({ statuses: [{ status: 'rejected', assignedUserId: 8, updateTime: 1 }] }), '9'),
    true,
  );
});

test('surprising shapes do not crash the grouping', () => {
  const odd = shift({
    title: 42 as unknown as string,
    assignedUserIds: 'nope' as unknown as number[],
    statuses: null as unknown as [],
    notes: [{ text: 'RF-2001' }],
  });
  const jobs = shiftsToPartials([odd]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].clientName, 'Untitled shift');
  assert.equal(jobs[0].ref, 'RF-2001');
});
