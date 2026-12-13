// Photos and videos as events, over real files (ported from Exocortex's app/packages/core/test/media.test.ts at
// 4ab8ff8): a JPEG with its camera's EXIF (time with its zone, GPS, make and model), an MP4 and a MOV with a movie header
// and an ISO 6709 place (made by ffmpeg), and a Google Photos export whose sidecar says when, where and who. Added
// here: an AVIF that ImageMagick (libheif with aom) made from the JPEG, whose EXIF is an ISO BMFF 'Exif' item as a
// phone's HEIC holds it, and a real HEIC (HEVC-coded, ftyp `heic`) that pillow-heif 1.8.1 (libheif 1.23.6 with x265
// 4.3) made from the same JPEG with its EXIF kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryArchive } from '../src/archive.ts';
import { exif, heif, movie } from '../src/importers/media.ts';
import { detect } from '../src/importers/index.ts';
import { Events, importArchive } from './helpers.ts';

const FX = (f: string) => new Uint8Array(readFileSync(new URL(`./fixtures/media/${f}`, import.meta.url)));
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-3, `${a} ≈ ${b}`);

test('a JPEG says when (with its zone), where and with what camera', () => {
  const m = exif(FX('paris.jpg'));
  assert.equal(m.time, Date.parse('2026-11-14T18:30:05+01:00'));
  near(m.lat, 48.8566); near(m.lon, 2.3522);
  assert.equal(m.camera, 'Apple iPhone 15');
  assert.deepEqual([m.width, m.height], [64, 48]);
  assert.deepEqual(exif(FX('takeout-IMG_0042.jpg')), {}); // no EXIF: nothing guessed
});

test('a HEIF image (an AVIF) says what its JPEG said, from its Exif item', () => {
  assert.deepEqual(heif(FX('paris.avif')), exif(FX('paris.jpg')));
  assert.deepEqual(heif(FX('paris.jpg')), {}); // not ISO BMFF: nothing guessed
  assert.deepEqual(heif(FX('basel.mp4')), {}); // ISO BMFF with no image items
});

test('a HEIC (HEVC) says when, where and with what camera, from its Exif item', () => {
  const b = FX('paris.heic');
  assert.equal(new TextDecoder().decode(b.subarray(4, 12)), 'ftypheic', 'a real HEIC, not an AVIF');
  const m = heif(b);
  assert.equal(m.time, Date.parse('2026-11-14T18:30:05+01:00'));
  near(m.lat, 48.8566); near(m.lon, 2.3522);
  assert.equal(m.camera, 'Apple iPhone 15');
  assert.deepEqual(m, exif(FX('paris.jpg')));
});

test('a movie says when and where, in an MP4 and in a MOV', () => {
  for (const f of ['basel.mp4', 'basel.mov']) {
    const m = movie(FX(f));
    assert.equal(m.time, Date.parse('2026-11-15T09:00:00Z'), f);
    near(m.lat, 47.5596); near(m.lon, 7.5886);
  }
});

test('an export of photos and videos becomes events, kept by hash', async () => {
  const a = new MemoryArchive('takeout.zip', {
    'Takeout/Google Photos/Photos from 2026/IMG_0042.jpg': FX('takeout-IMG_0042.jpg'),
    'Takeout/Google Photos/Photos from 2026/IMG_0042.jpg.supplemental-metadata.json': JSON.stringify({
      title: 'IMG_0042.jpg', description: 'Dinner at the harbour', photoTakenTime: { timestamp: '1763190000' },
      geoData: { latitude: 43.2965, longitude: 5.3698 }, people: [{ name: 'Sam Rivera' }],
    }),
    'Takeout/Google Photos/Photos from 2026/paris.jpg': FX('paris.jpg'),
    'Takeout/Google Photos/Photos from 2026/paris.avif': FX('paris.avif'),
    'Takeout/Google Photos/Photos from 2026/basel.mp4': FX('basel.mp4'),
  });
  assert.ok(detect(a.entries()).some((d) => d.importer.id === 'media'));
  const kept = new Map<string, number>();
  const s = new Events();
  const r = await importArchive(a, s, ['media'], async (dir, name, bytes) => { assert.equal(dir, 'frames'); if (kept.has(name)) return false; kept.set(name, (await bytes()).length); return true; });
  const evs = s.all;
  assert.deepEqual(evs.map((e) => e.kind).sort(), ['photo', 'photo', 'photo', 'video']);
  const dinner = evs.find((e) => e.title === 'IMG_0042.jpg')!;
  assert.equal(dinner.time, 1763190000 * 1000);
  assert.match(dinner.text ?? '', /Dinner at the harbour[\s\S]*Sam Rivera/);
  assert.deepEqual(dinner.people, ['sam rivera']);
  assert.match((dinner.payload as any).file, /^[0-9a-f]{64}\.jpg$/);
  assert.equal((dinner.payload as any).sha256, (dinner.payload as any).file.slice(0, 64));
  const avif = evs.find((e) => e.title === 'paris.avif')!;
  assert.equal(avif.time, Date.parse('2026-11-14T18:30:05+01:00'), 'the AVIF is placed by its own EXIF');
  near((avif.payload as any).lat, 48.8566);
  assert.equal(kept.size, 4);
  // a second import of the same export adds nothing
  const before = s.all.length;
  await importArchive(a, s, ['media'], async () => false);
  assert.equal(s.all.length, before);
  assert.ok(r.platforms.length >= 1);
  // Marseille, Paris and Basel: every picture with a place says it
  assert.equal(evs.filter((e) => typeof (e.payload as any).lat === 'number').length, 4);
});
