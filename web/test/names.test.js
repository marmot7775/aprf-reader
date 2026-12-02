// How the page orders and compares names. Strings compare one UTF-16 code unit at a time,
// which is the order report.py name_order gives the command line.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { APRF, rep, file, load, read } = require('./helpers.js');

// U+FF21 sorts after U+1F600 by UTF-16 code unit and before it by code point
const WIDE = 'Ａ';
const ASTRAL = '\u{1f600}';

test('columns, streams and files come in UTF-16 code unit order', async () => {
  const counts = { inbox: 1, [WIDE]: 2, [ASTRAL]: 3 };
  const doc = await read(file('r.json', [rep(0, [{ classification: counts }]), rep(0, undefined, { source: WIDE }), rep(0, undefined, { source: ASTRAL })]));
  assert.deepEqual(doc.streams.map((s) => s.source), ['P', ASTRAL, WIDE]);
  assert.deepEqual(doc.streams[0].columns, ['inbox', ASTRAL, WIDE]);
  assert.deepEqual(APRF.sortFiles([file(WIDE + '.json', '1'), file(ASTRAL + '.json', '1')]).map((f) => f.name), [ASTRAL + '.json', WIDE + '.json']);
  // The later file in that order is the copy of a repeated day that is kept
  const loaded = await load(file(WIDE + '.json', rep(0, [{ classification: { inbox: 111 } }])), file(ASTRAL + '.json', rep(0, [{ classification: { inbox: 222 } }])));
  assert.equal(loaded.reports[0].segments[0].classification.inbox, 111);
});
