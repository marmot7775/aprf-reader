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
    const doc = await read(file('r.json', rep(0, undefined, { sdi_used: value })));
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
