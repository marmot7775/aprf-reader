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
