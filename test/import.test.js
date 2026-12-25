import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';

const source = readFileSync(new URL('../web/import.js.txt', import.meta.url), 'utf8');
const kit = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const box = (type, ...body) => { const b = Buffer.concat(body); return Buffer.concat([u32(b.length + 8), Buffer.from(type, 'latin1'), b]); };
const handler = (kind, ...more) => box('mdia', box('hdlr', u32(0), u32(0), Buffer.from(kind), Buffer.alloc(13)), ...more);
function mp4({ time, w, h, sideways = false, gps = '' }) {
  const mvhd = box('mvhd', u32(0), u32(time ? time + 2082844800 : 0), Buffer.alloc(92));
  const matrix = Buffer.alloc(36); matrix.writeInt32BE(sideways ? 0 : 65536, 0); matrix.writeInt32BE(sideways ? 65536 : 0, 4);
  const tkhd = box('tkhd', u32(0), Buffer.alloc(36), matrix, u32(w * 65536), u32(h * 65536));
  const udta = gps ? [box('udta', box('\xa9xyz', Buffer.from(gps)))] : [];
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.from('picture data')), box('moov', mvhd, box('trak', tkhd, handler('vide')), ...udta)]);
}
function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, data, packed] of files) {
    const body = packed ? deflateRawSync(data) : data, n = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(packed ? 8 : 0, 8); head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(packed ? 8 : 0, 10); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(head, n, body); dir.push(c, n); at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
const T = 1577908800;                             // 1 Jan 2020, 20:00 UTC

test('reads time and size, and swaps the sides of rotated video', async () => {
  const a = await kit.readClip(new Blob([mp4({ time: T, w: 1088, h: 1088 })]));
  assert.deepEqual([a.time, a.w, a.h], [T, 1088, 1088]);
  assert.ok(kit.isSpectacles(a));
  const b = await kit.readClip(new Blob([mp4({ time: T, w: 1920, h: 1080, sideways: true })]));
  assert.deepEqual([b.w, b.h], [1080, 1920]);
  assert.ok(!kit.isSpectacles(b));
});

test('blanks GPS without changing the size or the picture', async () => {
  const blob = new Blob([mp4({ time: T, w: 1088, h: 1088, gps: '+51.4779-000.0015/' })]);
  const out = kit.cleanClip(blob, await kit.readClip(blob));
  const bytes = Buffer.from(await out.arrayBuffer());
  assert.equal(out.size, blob.size);
  assert.ok(!bytes.includes('+51.4779') && !bytes.includes('udta') && bytes.includes('picture data'));
  assert.equal((await kit.readClip(out)).time, T);
});

// A video with a second track that holds GPS samples, mixed in between the picture data as cameras do.
function tracked({ wide = false, fixed = false, kind = 'meta', shift = 0, extra = [] } = {}) {
  const ftyp = box('ftyp', Buffer.from('isom0000')), bits = ['PIC1', 'GPS-one', 'GPS-two', 'PIC2', 'GPS-six', 'PIC3'];
  const start = ftyp.length + 8, at = (i) => start + bits.slice(0, i).join('').length + shift;
  const off = [at(1), at(4)], table = wide ? box('co64', u32(0), u32(2), ...off.flatMap((n) => [u32(0), u32(n)])) : box('stco', u32(0), u32(2), ...off.map(u32));
  const stbl = box('stbl', table, box('stsz', u32(0), u32(fixed ? 7 : 0), u32(3), ...(fixed ? [] : [7, 7, 7].map(u32))), box('stsc', u32(0), u32(2), ...[1, 2, 1, 2, 1, 1].map(u32)));
  const size = [Buffer.alloc(40), u32(65536), Buffer.alloc(32), u32(1088 * 65536), u32(1088 * 65536)];
  const moov = box('moov', box('trak', box('tkhd', ...size), box('tref', box('cdsc', u32(2))), handler('vide', box('udta', Buffer.from('GPS-deep')), box('minf', box('uuid', Buffer.from('GPS-deeper'))))),
    box('trak', box('tkhd', Buffer.alloc(84)), handler(kind, box('minf', stbl))));
  return Buffer.concat([ftyp, box('mdat', Buffer.from(bits.join(''))), moov, ...extra]);
}
test('blanks GPS kept as its own track or deep in the file, and leaves the picture', async () => {
  for (const o of [{}, { wide: true }, { fixed: true }, { kind: 'camm' }]) {
    const blob = new Blob([tracked(o)]), info = await kit.readClip(blob), out = kit.cleanClip(blob, info), bytes = Buffer.from(await out.arrayBuffer());
    assert.equal(out.size, blob.size);
    assert.ok(!bytes.includes('GPS') && !bytes.includes('cdsc'));
    for (const part of ['PIC1', 'PIC2', 'PIC3']) assert.ok(bytes.includes(part));
    assert.deepEqual([info.w, info.h], [1088, 1088]);
    assert.equal((await kit.readClip(out)).strip.length, 0);
  }
  const sound = new Blob([tracked({ kind: 'soun' })]);
  assert.ok(Buffer.from(await kit.cleanClip(sound, await kit.readClip(sound)).arrayBuffer()).includes('GPS-one'));   // sound samples are not touched
});

test('leaves out a video whose hidden data it cannot find', async () => {
  const bad = [tracked({ shift: 9999 }), tracked({ extra: [box('moof', box('mfhd', u32(0)))] })];
  const r = await kit.scan(bad.map((b, i) => new File([b], `${i}.mp4`)));
  assert.equal(r.clips.length, 0);
  assert.ok(r.problems.length === 2 && r.problems.every((p) => p.includes('hidden data')));
});

test('reads stored and compressed zip entries, ignoring overlays and Mac leftovers', async () => {
  const clip = mp4({ time: T, w: 1088, h: 1088 });
  const file = new File([zip([['memories/2020-01-01_a-main.mp4', clip, false], ['memories/2020-01-01_b-main.mp4', mp4({ time: T + 60, w: 1080, h: 1920 }), true],
    ['memories/2020-01-01_a-overlay.mp4', clip, false], ['__MACOSX/memories/._x.mp4', clip, false], ['memories/pic.jpg', Buffer.from('x'), false]])], 'mydata.zip');
  const r = await kit.scan([file]);
  assert.deepEqual(r.clips.map((c) => [c.time - T, c.w]), [[0, 1088], [60, 1080]]);
  assert.equal(r.problems.length, 0);
});

test('reports a broken zip and an unreadable video instead of stopping', async () => {
  const r = await kit.scan([new File(['nope'], 'part-2.zip'), new File(['nope'], 'a.mp4'), new File([mp4({ time: T, w: 1088, h: 1088 })], 'b.mp4')]);
  assert.equal(r.clips.length, 1);
  assert.equal(r.problems.length, 2);
});

test("corrects file times that are 6 hours late, using Snapchat's index", async () => {
  const times = [0, 500, 9000, 86400, 200000].map((s) => T + s);
  const rows = times.map((t) => ({ 'Media Type': 'Video', Date: new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' }));
  const files = times.map((t, i) => new File([mp4({ time: t + 21600 + 10, w: 1088, h: 1088 })], `c${i}.mp4`));
  const r = await kit.scan([...files, new File([JSON.stringify({ 'Saved Media': rows })], 'memories_history.json')]);
  assert.equal(r.shift.offset, 21600);
  assert.deepEqual(r.clips.map((c) => c.time), times);
});

test('leaves times alone when the index does not match', () => {
  const clips = [1, 2, 3, 4].map((i) => ({ name: 'x.mp4', time: T + i * 7000 }));
  assert.equal(kit.alignTimes(clips, [T + 5e7]).hits, 0);
  assert.equal(clips[0].time, T + 7000);
});

test('ignores a camera clock that was reset, and uses the file time instead', async () => {
  const times = [0, 500, 9000, 40000].map((s) => T + s);
  const rows = times.map((t) => ({ 'Media Type': 'Video', Date: new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' }));
  const index = new File([JSON.stringify({ 'Saved Media': rows })], 'memories_history.json');
  const files = times.map((t, i) => new File([mp4({ time: 86400 * (i + 1), w: 1088, h: 1088 })], `2020-01-01_${i}.mp4`, { lastModified: (t + 21600) * 1000 }));
  assert.deepEqual((await kit.scan([...files, index])).clips.map((c) => c.time), times);
  const lost = await kit.scan([new File([mp4({ time: 86400, w: 1088, h: 1088 })], '2020-01-01_x.mp4', { lastModified: Date.now() })]);
  assert.equal(new Date(lost.clips[0].time * 1000).toISOString(), '2020-01-01T12:00:00.000Z');
});

test('falls back to the date in the name, and names clips by content', async () => {
  const r = await kit.scan([new File([mp4({ time: 0, w: 1088, h: 1088 })], '2020-01-01_x.mp4')]);
  assert.equal(new Date(r.clips[0].time * 1000).toISOString(), '2020-01-01T12:00:00.000Z');
  const name = await kit.clipName(new Blob(['abc']), T, 'IMG.MOV');
  assert.equal(name, '2020-01-01_200000_ba7816bf8f01.mov');
});
