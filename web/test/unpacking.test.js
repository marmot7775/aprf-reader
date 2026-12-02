// Gzip files, zip members and mailbox exports as the page unpacks them. The browser's own
// gzip reader refuses a file of several members or one padded with zeros, both of which the
// command line reads, so the page unpacks gzip itself.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { rep, utf8, file, read } = require('./helpers.js');

const RAW = utf8(JSON.stringify(rep(0)));
const BAD_GZIP = 'not a readable gzip file';
const join = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
const gz = (bytes, options) => new Uint8Array(zlib.gzipSync(bytes, options));

test('gzip the command line reads is read by the page too', async () => {
  const cases = {
    'plain.json.gz': gz(RAW),
    'members.json.gz': join(gz(RAW.subarray(0, 150)), gz(RAW.subarray(150))),
    'padded.json.gz': join(gz(RAW), new Uint8Array(8)),
    'members_padded.json.gz': join(gz(RAW.subarray(0, 150)), new Uint8Array(3), gz(RAW.subarray(150)), new Uint8Array(5)),
    'stored.json.gz': gz(RAW, { level: 0 }),
    'fixed.json.gz': gz(RAW, { strategy: zlib.constants.Z_FIXED }),
    'best.json.gz': gz(utf8('[' + new Array(400).fill(JSON.stringify(rep(0))).join(',') + ']'), { level: 9 }),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const doc = await read(file(name, bytes));
    assert.equal(doc.reports, 1, name);
    assert.deepEqual(doc.skipped, [], name);
  }
});

test('a damaged gzip file is skipped with the reader\'s own reason', async () => {
  const good = gz(RAW);
  const cases = {
    'cut.json.gz': good.subarray(0, good.length - 6),
    'cut_short.json.gz': good.subarray(0, 40),
    'junk.json.gz': join(good, utf8('junk')),
    'crc.json.gz': join(good.subarray(0, good.length - 8), new Uint8Array(4), good.subarray(good.length - 4)),
    'header.json.gz': new Uint8Array([0x1f, 0x8b, 8]),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const doc = await read(file(name, bytes));
    assert.deepEqual(doc.skipped, [{ where: name, reason: BAD_GZIP }], name);
  }
});

test('gzip that unpacks to more than 10 MB is refused, across members too', async () => {
  const six = gz(new Uint8Array(6 * 1024 * 1024).fill(32));
  const doc = await read(file('bomb.json.gz', join(six, six)));
  assert.deepEqual(doc.skipped, [{ where: 'bomb.json.gz', reason: 'larger than 10 MB unpacked' }]);
});

test('a zip member packed with bzip2 or LZMA is skipped with a reason that says what to do', async () => {
  const { zip, APRF } = require('./helpers.js');
  const reason = 'packed in the zip with a method this reader does not unpack, such as bzip2 or LZMA; zip it again the standard way';
  const doc = await read(file('p.zip', zip([['a.json', RAW], ['b.json', RAW, 12], ['c.json', RAW, 14]])));
  assert.equal(doc.reports, 1);
  assert.deepEqual(doc.skipped, [{ where: 'p.zip/b.json', reason }, { where: 'p.zip/c.json', reason }]);
  // The usage note counts it with the other failed unpacks, not as a parse failure
  assert.equal(APRF.skipCode(reason), 'unpack_failed');
});

// ---- mailbox exports ----

const { eml, load } = require('./helpers.js');
const boxed = (n, text) => 'From sender' + n + '@example.net Thu Oct  1 00:00:00 2026\n' + text + '\n';

test('a mailbox is split at lines that start with From, CRLF or LF', async () => {
  const one = eml(rep(0), 'APRF: 20261001_example.com_s1_P', '20261001_example.com_s1_P.json').replace(/\n/g, '\r\n');
  const two = eml(rep(1), 'APRF: 20261002_example.com_s1_P', '20261002_example.com_s1_P.json');
  // "\rFrom " is not the start of a line, and neither is "From" in the middle of one
  const doc = await read(file('crlf.mbox', boxed(1, one).replace(/\n$/, '\r\nnote\rFrom here on, not From there\r\n\r\n') + boxed(2, two)));
  assert.equal(doc.reports, 2);
  assert.deepEqual(doc.skipped, []);
  assert.deepEqual(doc.warnings, []);
});

test('a mailbox export larger than one string can hold is read message by message', async () => {
  // V8 caps a string near 512 MB; the mailbox used to be turned into one string
  const first = utf8(boxed(1, eml(rep(0), 'APRF: x', 'a.json')));
  const huge = utf8('From big@example.net Thu Oct  1 00:00:00 2026\n');
  const last = utf8('\n' + boxed(3, eml(rep(1), 'APRF: x', 'b.json')));
  const bytes = new Uint8Array(540 * 1024 * 1024);
  bytes.set(first, 0);
  bytes.set(huge, first.length);
  bytes.set(last, bytes.length - last.length);
  const loaded = await load(file('All mail.mbox', bytes), file('other.json', rep(5)));
  assert.equal(loaded.reports.length, 3);
  // The message in the middle is 540 MB of nothing: skipped by itself, with a reason
  assert.deepEqual(loaded.skipped, [['All mail.mbox message 2', 'larger than 256 MB, more than the page reads in one message; the command line reads it']]);
});

test('a file the browser could not hand over is skipped, and the other files are still read', async () => {
  const { APRF } = require('./helpers.js');
  const loaded = await load({ name: 'Takeout.mbox', bytes: null }, file('a.json', rep(0)));
  assert.equal(loaded.reports.length, 1);
  assert.deepEqual(loaded.skipped, [['Takeout.mbox', 'too large for the browser to read; the command line reads it, or export a smaller mailbox']]);
  assert.deepEqual(loaded.skipped.map(([, r]) => APRF.skipCode(r)), ['too_large']);
  assert.equal(APRF.skipCode('larger than 256 MB, more than the page reads in one message; the command line reads it'), 'too_large');
});

const NO_MESSAGES = 'no messages found; a mailbox export starts each message with a From line';

test('a file named .mbox that holds no mailbox gets a line saying so', async () => {
  const { APRF } = require('./helpers.js');
  for (const text of ['this is not a mailbox\n', '', JSON.stringify(rep(0))]) {
    const doc = await read(file('x.mbox', text), file('a.json', rep(4)));
    assert.equal(doc.reports, 1);
    assert.deepEqual(doc.skipped, [{ where: 'x.mbox', reason: NO_MESSAGES }]);
  }
  assert.equal(APRF.skipCode(NO_MESSAGES), 'no_report_attached');
});

test('one saved email named .mbox is read as that email', async () => {
  const doc = await read(file('saved.mbox', eml(rep(0), 'APRF: 20261001_example.com_s1_P', '20261001_example.com_s1_P.json')));
  assert.equal(doc.reports, 1);
  assert.deepEqual(doc.skipped, []);
});
