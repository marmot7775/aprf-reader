// Checks the page makes on one report against the draft.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rep, file, read } = require('./helpers.js');

const SDI_WARNING = 'sdi_used is not N/A, N/F, or the sdi value as published in DNS (section 5.2.1)';
const warnings = (doc) => doc.warnings.map((w) => w.warning);

// Section 4.3: the separator MUST be a printable ASCII character, and MUST NOT be ; = or ,
test('a well-formed sdi_used is kept whole, hyphen separator and all', async () => {
  for (const value of ['X-Signer-Info,-', 'Hdr,^', 'Hdr,!', 'Hdr,~', 'Hdr,+', 'Hdr,:', 'Hdr,<', 'Hdr,>', 'a;b,-']) {
    const doc = await read(file('r.json', rep(0, [{ segment: ['A'], classification: { inbox: 1000 } }], { sdi_used: value })));
    assert.deepEqual(doc.warnings, [], value);
    assert.deepEqual(doc.streams[0].notes, ['SDI used: ' + value]);
  }
});

test('a separator that is not printable ASCII brings the section 5.2.1 warning', async () => {
  for (const value of ['Hdr,é', 'Hdr,\u0000', 'Hdr,\u007f', 'Hdr,\u001c', 'Hdr,\u0085', 'Hdr,﻿', 'Hdr,\u{1f600}', 'Hdr, ', 'Hdr,;', 'Hdr,=', 'Hdr,,', 'Hdr,^^', 'Hdr,', 'Hdr,^\n']) {
    const doc = await read(file('r.json', rep(0, undefined, { sdi_used: value })));
    assert.deepEqual(warnings(doc), [SDI_WARNING], JSON.stringify(value));
  }
});

test('the decoration around a value that is not well formed is still trimmed', async () => {
  const doc = await read(file('r.json', [rep(0, undefined, { sdi_used: '- X-Thing -' })]));
  assert.deepEqual(doc.streams[0].notes, ['SDI used: X-Thing']);
});

// Section 4.3: "There MUST be a limit of four parts within the header."
test('a segment with more than four parts is read, with a warning that names section 4.3', async () => {
  const seg = (...path) => ({ segment: path, classification: { inbox: 1 } });
  const doc = await read(file('r.json', rep(0, [seg('a', 'b', 'c', 'd'), seg('a', 'b', 'c', 'd', 'e', 'f'), seg('a', 'b', 'c', 'd', 'e')], { sdi_used: 'Hdr,^' })));
  assert.deepEqual(doc.warnings, [
    { warning: 'segment has 6 parts; section 4.3 allows four. Read as given', times: 1, first: 'r.json', detail: 'body[1]' },
    { warning: 'segment has 5 parts; section 4.3 allows four. Read as given', times: 1, first: 'r.json', detail: 'body[2]' },
  ]);
  assert.deepEqual(doc.streams[0].days[0].segments[1].segment, ['a', 'b', 'c', 'd', 'e', 'f']);
});

// The page's wording for a refused value is the reference; report.py _shown prints the same.
test('a refused value is printed as JSON.stringify writes it', async () => {
  const skip = async (header, counts) => (await read(file('r.json', rep(0, counts ? [{ classification: counts }] : undefined, header)))).skipped[0].reason;
  assert.equal(await skip({ report_start: 1e21, report_end: 1e21 }), 'header.report_end is out of range (section 5.2.1): 1e+21');
  assert.equal(await skip({}, { x: 1e-7 }), 'body[0].classification.x is not a count (section 6): 1e-7');
  assert.equal(await skip({}, { x: [['x', 100000000000000.0]] }), 'body[0].classification.x is not a count (section 6): [["x",100000000000000]]');
  // Keys that are whole numbers are met first, so 5 is named before x
  assert.equal(await skip({}, { x: -1, 5: 'bad' }), 'body[0].classification.5 is not a count (section 6): "bad"');
});

test('one deeply nested value in a list costs that item only', async () => {
  for (const depth of [33, 1100, 50000]) {
    const deep = '['.repeat(depth) + ']'.repeat(depth);
    const text = '[' + JSON.stringify(rep(0)) + ', ' + deep + ', ' + JSON.stringify(rep(1)) + ']';
    const doc = await read(file('a.json', text));
    assert.equal(doc.reports, 2, 'depth ' + depth);
    assert.deepEqual(doc.skipped, [{ where: 'a.json report 2', reason: 'JSON nested too deeply' }]);
  }
});
