// Google Takeout's Location History (a hand-written fixture in Google's documented shape: fixtures/location/README.md):
// each stay is a 'place.visit', each move a 'move', each raw fix a 'location', with lat and lon in degrees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Events, FX, importPath } from './helpers.ts';

test('a Takeout Location History becomes stays, moves and fixes', async () => {
  const s = new Events();
  const r = await importPath(FX + 'location', s, ['google-location']);
  assert.deepEqual(r.platforms.map((p) => [p.id, p.counts]), [['google-location', { 'place.visit': 2, move: 1, location: 2 }]]);
  const [eiffel, basel] = s.where({ kind: 'place.visit' }).sort((a, b) => a.time - b.time);
  assert.equal(eiffel!.time, Date.parse('2026-11-14T17:05:12.345Z'));
  assert.equal(eiffel!.title, 'Tour Eiffel');
  assert.deepEqual(eiffel!.payload, { lat: 48.8583701, lon: 2.2944813, end: Date.parse('2026-11-14T18:40:00Z'), placeId: 'ChIJLU7jZClu5kcR4PcOOO6p3I0', address: 'Av. Gustave Eiffel, 75007 Paris, France', semanticType: undefined, confidence: 'HIGH_CONFIDENCE' });
  assert.equal(basel!.time, 1794734760000, 'the older timestampMs form');
  const [move] = s.where({ kind: 'move' });
  assert.equal(move!.title, 'in train');
  assert.equal((move!.payload as any).toLat, 47.547645);
  assert.equal((move!.payload as any).distance, 437120);
  const fixes = s.where({ kind: 'location' }).sort((a, b) => a.time - b.time);
  assert.deepEqual(fixes.map((f) => [f.time, (f.payload as any).lat, (f.payload as any).lon]), [[Date.parse('2026-11-14T18:30:05Z'), 48.8566, 2.3522], [1794736800000, 47.5596, 7.5886]], 'a fix with no time or no point is left out');
  assert.ok(s.all.every((e) => e.source === 'google' && e.actor === 'me' && e.type === 'import.item'));
  const again = new Events();
  await importPath(FX + 'location', again, ['google-location']);
  assert.deepEqual(again.all.map((e) => e.id).sort(), s.all.map((e) => e.id).sort(), 'ids are the same on a second import');
});

test('a phone\'s Timeline.json becomes stays, a move and fixes, keyed as the Takeout forms key them', async () => {
  const s = new Events();
  const r = await importPath(FX + 'location-timeline', s, ['google-location']);
  assert.deepEqual(r.platforms.map((p) => [p.id, p.counts]), [['google-location', { 'place.visit': 2, move: 1, location: 3 }]], 'a stay with no point, a path point that is no point, a signal with no time or no position: left out');
  const [eiffel, home] = s.where({ kind: 'place.visit' }).sort((a, b) => a.time - b.time);
  assert.equal(eiffel!.time, Date.parse('2026-11-14T17:05:00Z'), 'the time with its offset');
  assert.deepEqual(eiffel!.payload, { lat: 48.8583701, lon: 2.2944813, end: Date.parse('2026-11-14T18:40:00Z'), placeId: 'ChIJLU7jZClu5kcR4PcOOO6p3I0', semanticType: 'UNKNOWN', probability: 0.78 });
  assert.equal((home!.payload as any).semanticType, 'INFERRED_HOME');
  const [move] = s.where({ kind: 'move' });
  assert.equal(move!.title, 'in train');
  assert.deepEqual([(move!.payload as any).toLat, (move!.payload as any).toLon, (move!.payload as any).distance], [47.547645, 7.589557, 437120]);
  const fixes = s.where({ kind: 'location' }).sort((a, b) => a.time - b.time);
  assert.deepEqual(fixes.map((f) => [f.time, (f.payload as any).lat, (f.payload as any).lon, (f.payload as any).source]), [
    [Date.parse('2026-11-14T18:30:05Z'), 48.8566, 2.3522, 'WIFI'],
    [Date.parse('2026-11-15T16:04:00Z'), 47.5476, 7.5896, 'timelinePath'],
    [Date.parse('2026-11-15T16:31:00Z'), 47.5596, 7.5886, 'timelinePath'],
  ]);
  // The Paris fix is the same fix Takeout's Records.json holds (fixtures/location): one id, so one event in a store.
  const takeout = new Events();
  await importPath(FX + 'location', takeout, ['google-location']);
  assert.ok(takeout.byId.has(fixes[0]!.id), 'one fix in both exports is one event');
});
