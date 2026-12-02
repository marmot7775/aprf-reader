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

// One rule in both readers (report.py name_key): lower case, NFKC, then each label that is
// not ASCII written as xn-- and its Punycode. ß and final sigma stay letters of their own.
test('international names are grouped by their xn-- form, and sharp s is not ss', async () => {
  const cases = [
    ['bücher.example', 'xn--bcher-kva.example'],
    ['BÜCHER.example', 'xn--bcher-kva.example'],
    ['straße.example', 'xn--strae-oqa.example'],
    ['strasse.example', 'strasse.example'],
    ['ς', 'xn--3xa'],
    ['σ', 'xn--4xa'],
    ['bücher..example', 'xn--bcher-kva..example'],
    ['.ö', '.xn--nda'],
    ['例え.テスト', 'xn--r8jz45g.xn--zckzah'],
    // An IPv4-looking or xn-- label beside one that is not ASCII is no reason to give up
    ['xn--zz.bücher.1', 'xn--zz.xn--bcher-kva.1'],
    ['bü_cher.example', 'bü_cher.example'],
  ];
  const doc = await read(file('r.json', cases.map(([name], i) => rep(0, undefined, { dkim_domain: name, source: 'P' + String(i).padStart(2, '0') }))));
  assert.deepEqual(doc.streams.map((s) => [s.domain, s.domain_key]), cases);
});

test('straße.example and strasse.example are two streams, and neither replaces the other', async () => {
  const doc = await read(
    file('a.json', rep(0, [{ classification: { inbox: 100 } }], { dkim_domain: 'straße.example' })),
    file('b.json', rep(0, [{ classification: { inbox: 900 } }], { dkim_domain: 'strasse.example' })),
    file('c.json', rep(1, undefined, { dkim_domain: 'xn--strae-oqa.example' })));
  assert.equal(doc.reports, 3);
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(doc.streams.map((s) => [s.domain_key, s.days.length]), [['strasse.example', 1], ['xn--strae-oqa.example', 2]]);
});
