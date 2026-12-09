import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hourRange,
  layoutLanes,
  mondayOf,
  placeWeek,
  resolveWeekStart,
  segmentForDay,
  weekDays,
} from '../src/lib/week';
import { businessInstant, type Job } from '../src/lib/domain';

function job(start?: string, end?: string, id = 'j'): Job {
  return {
    id,
    clientName: 'Test',
    status: 'accepted',
    eventStart: start,
    eventEnd: end,
    crew: [],
    sources: [],
    matchConfidence: 'exact',
  };
}

test('weeks start on Monday', () => {
  assert.equal(mondayOf('2026-12-09'), '2026-12-07'); // Wednesday
  assert.equal(mondayOf('2026-12-07'), '2026-12-07'); // Monday itself
  assert.equal(mondayOf('2026-12-13'), '2026-12-07'); // Sunday belongs to the week before
  assert.deepEqual(weekDays('2026-12-28').slice(-2), ['2027-01-02', '2027-01-03']);
});

test('the requested week is snapped to Monday; junk falls back to this week', () => {
  const now = new Date(businessInstant(2026, 12, 9, 10));
  assert.equal(resolveWeekStart('2026-12-17', now), '2026-12-14');
  assert.equal(resolveWeekStart(undefined, now), '2026-12-07');
  assert.equal(resolveWeekStart('2026-02-31', now), '2026-12-07');
  assert.equal(resolveWeekStart('next week', now), '2026-12-07');
});

test('"this week" is the Auckland week even when UTC is still on Sunday', () => {
  // 9am Monday 7 Dec in Auckland is 20:00 Sunday 6 Dec UTC.
  const now = new Date(businessInstant(2026, 12, 7, 9));
  assert.equal(now.getUTCDay(), 0);
  assert.equal(resolveWeekStart(undefined, now), '2026-12-07');
});

test('a same-day job sits at its Auckland hours', () => {
  const j = job(businessInstant(2026, 12, 9, 10), businessInstant(2026, 12, 9, 16, 30));
  const seg = segmentForDay(j, '2026-12-09');
  assert.ok(seg);
  assert.equal(seg.start, 600);
  assert.equal(seg.end, 990);
  assert.equal(seg.allDay, false);
  assert.equal(segmentForDay(j, '2026-12-10'), null);
});

test('a job past midnight splits across two days', () => {
  const j = job(businessInstant(2026, 12, 9, 18), businessInstant(2026, 12, 10, 2));
  const a = segmentForDay(j, '2026-12-09');
  const b = segmentForDay(j, '2026-12-10');
  assert.equal(a?.end, 24 * 60);
  assert.equal(a?.continuesAfter, true);
  assert.equal(b?.start, 0);
  assert.equal(b?.end, 120);
  assert.equal(b?.continuesBefore, true);
});

test('a job ending exactly at midnight does not spill into the next day', () => {
  const j = job(businessInstant(2026, 12, 9, 18), businessInstant(2026, 12, 10, 0));
  assert.equal(segmentForDay(j, '2026-12-10'), null);
  assert.equal(segmentForDay(j, '2026-12-09')?.continuesAfter, false);
});

test('a multi-day hire is an all-day banner on every day it covers', () => {
  const j = job(businessInstant(2026, 12, 8, 9), businessInstant(2026, 12, 10, 15));
  assert.equal(segmentForDay(j, '2026-12-08')?.allDay, true);
  assert.equal(segmentForDay(j, '2026-12-09')?.allDay, true);
  assert.equal(segmentForDay(j, '2026-12-10')?.allDay, true);
  // A late show running past midnight is not a hire: it stays timed.
  const late = job(businessInstant(2026, 12, 8, 19), businessInstant(2026, 12, 9, 1));
  assert.equal(segmentForDay(late, '2026-12-08')?.allDay, false);
});

test('a date with no time and no end is all-day; undated jobs never appear', () => {
  assert.equal(segmentForDay(job(businessInstant(2026, 12, 9, 0)), '2026-12-09')?.allDay, true);
  assert.equal(segmentForDay(job(undefined), '2026-12-09'), null);
});

test('overlapping jobs share the width; separate ones get it all', () => {
  const at = (h1: number, h2: number, id: string) =>
    segmentForDay(job(businessInstant(2026, 12, 9, h1), businessInstant(2026, 12, 9, h2), id), '2026-12-09')!;
  const laid = layoutLanes([at(9, 12, 'a'), at(10, 13, 'b'), at(11, 12, 'c'), at(15, 17, 'd')]);
  const by = Object.fromEntries(laid.map((s) => [s.job.id, s]));
  assert.equal(by.a.lanes, 3);
  assert.equal(new Set([by.a.lane, by.b.lane, by.c.lane]).size, 3);
  assert.equal(by.d.lanes, 1);
  assert.equal(by.d.lane, 0);
});

test('the hour range widens for early and late work but never inverts', () => {
  const seg = (h1: number, h2: number) =>
    segmentForDay(job(businessInstant(2026, 12, 9, h1), businessInstant(2026, 12, 9, h2)), '2026-12-09')!;
  assert.deepEqual(hourRange([]), { from: 7, to: 22 });
  assert.deepEqual(hourRange([seg(5, 9), seg(20, 23)]), { from: 5, to: 23 });
});

test('a block widens into free lanes beside it', () => {
  const at = (h1: number, h2: number, id: string) =>
    segmentForDay(job(businessInstant(2026, 12, 9, h1), businessInstant(2026, 12, 9, h2), id), '2026-12-09')!;
  // a overlaps b and c; b and c do not overlap each other; d sits beside a only.
  const laid = layoutLanes([at(9, 17, 'a'), at(9, 11, 'b'), at(12, 14, 'c'), at(9, 10, 'x')]);
  const by = Object.fromEntries(laid.map((s) => [s.job.id, s]));
  assert.equal(by.a.lanes, 3);
  // c starts after b and x end, so it reuses a lane and can stretch right.
  assert.ok(by.c.span >= 1);
  assert.ok(by.c.lane + by.c.span <= by.c.lanes);
  for (const s of laid) assert.ok(s.lane + s.span <= s.lanes);
});

test('multi-day hires and early overnight tails go to the all-day strip', () => {
  const hire = job(businessInstant(2026, 12, 8, 12), businessInstant(2026, 12, 10, 12), 'hire');
  const late = job(businessInstant(2026, 12, 8, 20), businessInstant(2026, 12, 9, 1, 45), 'late');
  const day = job(businessInstant(2026, 12, 9, 10), businessInstant(2026, 12, 9, 14), 'day');
  const { range, days } = placeWeek([hire, late, day], ['2026-12-08', '2026-12-09']);
  // The 1:45am tail does not drag the grid back to midnight.
  assert.equal(range.from, 7);
  const wed = days[1];
  assert.deepEqual(wed.allDay.map((s) => s.job.id).sort(), ['hire', 'late']);
  assert.deepEqual(wed.timed.map((s) => s.job.id), ['day']);
  // Tuesday: the hire is a banner even on its first, part-day.
  assert.ok(days[0].allDay.some((s) => s.job.id === 'hire'));
  assert.ok(days[0].timed.some((s) => s.job.id === 'late'));
});
