// Synthetic QA only. Example: node scripts/make-anki-fixture.mjs --notes 2000 --media 150
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { loadSqlite } from '../src/anki/sqlite.js';
import { buildZip } from '../src/anki/zip-write.js';

const { values } = parseArgs({ options: {
  notes: { type: 'string', default: '2000' }, media: { type: 'string', default: '150' },
  out: { type: 'string', default: '/tmp/cc-anki-grande.apkg' },
  name: { type: 'string', default: 'QA Grande' },
} });
const count = Number(values.notes), mediaCount = Number(values.media);
if (!Number.isSafeInteger(count) || count < 3 || !Number.isSafeInteger(mediaCount) || mediaCount < 0) {
  throw new Error('Expected at least 3 notes and a nonnegative media count.');
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0oUAAAAASUVORK5CYII=', 'base64');
const wav = Buffer.alloc(8044); // One second, 8-bit PCM, 8 kHz.
wav.write('RIFF'); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32);
wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
for (let i = 44; i < wav.length; i++) wav[i] = 128 + Math.round(32 * Math.sin((i - 44) * Math.PI / 10));
const media = {}, entries = [];
for (let i = 0; i < mediaCount; i++) {
  media[i] = i === 0 ? 'qa.wav' : `qa-${i}.png`;
  entries.push({ name: String(i), data: i === 0 ? wav : png });
}
const models = Object.fromEntries(['QA Basic', 'QA Image', 'QA Cloze'].map((name, i) => {
  const id = 101 + i, front = i === 2 ? '{{cloze:Front}}' : '{{Front}}';
  return [id, { id, name, type: i === 2 ? 1 : 0, css: '',
    flds: ['Front', 'Back'].map((name, ord) => ({ name, ord })),
    tmpls: [{ name, ord: 0, qfmt: front, afmt: `${i === 2 ? front : '{{FrontSide}}'}<hr>{{Back}}` }] }];
}));
const decks = Object.fromEntries([11, 12, 13].map((id, i) => [id, { id, name: values.name + ['', '::QA A', '::QA B'][i] }]));
const day = 86400, now = Math.floor(Date.now() / 1000), crt = Math.floor(now / day) * day - 100 * day;
const SQL = await loadSqlite();
const db = new SQL.Database();
db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,dty integer,usn integer,ls integer,conf text,models text,decks text,dconf text,tags text);
  CREATE TABLE notes (id integer PRIMARY KEY,guid text,mid integer,mod integer,usn integer,tags text,flds text,sfld integer,csum integer,flags integer,data text);
  CREATE TABLE cards (id integer PRIMARY KEY,nid integer,did integer,ord integer,mod integer,usn integer,type integer,queue integer,due integer,ivl integer,factor integer,reps integer,lapses integer,left integer,odue integer,odid integer,flags integer,data text);
  CREATE TABLE revlog (id integer PRIMARY KEY,cid integer,usn integer,ease integer,ivl integer,lastIvl integer,factor integer,time integer,type integer);`);
db.run('INSERT INTO col VALUES(1,?,0,0,11,0,0,0,?,?,?,?,?)', [crt, '{"schedVer":2}', JSON.stringify(models), JSON.stringify(decks), '{}', '{}']);
const note = db.prepare("INSERT INTO notes VALUES(?,?,?,?,0,' qa ',?,?,0,0,'')");
const card = db.prepare("INSERT INTO cards VALUES(?,?,?,0,?,0,?,?,?,?,?,?,0,0,0,0,0,'')");
for (let i = 0; i < count; i++) {
  const id = (crt + day) * 1000 + i;
  const [type, queue, due, ivl, reps] = i === 3 ? [2,2,130,7,4] : i === 4 ? [1,1,now+day,0,1] : i === 5 ? [0,-1,i,0,0] : [0,0,i,0,0];
  const label = `QA front ${i}`;
  let front = i % 3 === 2 ? `QA {{c1::${label}::hint}}` : label;
  if (i < mediaCount) front += i === 0 ? '[sound:qa.wav]' : `<img src="${media[i]}">`;
  note.run([id, `${values.name}-${i}`, 101 + i % 3, crt, `${front}\x1fQA back ${i}`, label]);
  card.run([id + 500000, id, i === count - 1 ? 13 : 12, crt, type, queue, due, ivl, 2500, reps]);
  if (i === 3) db.run('INSERT INTO revlog VALUES(?,?,0,3,7,3,2500,1000,1)', [(crt + 90 * day) * 1000, id + 500000]);
}
note.free(); card.free();
entries.push({ name: 'collection.anki2', data: db.export() }, { name: 'media', data: Buffer.from(JSON.stringify(media)) });
db.close();
writeFileSync(values.out, buildZip(entries));
console.log(`${values.out}: ${count} notes, 3 note types, ${mediaCount} media files`);
