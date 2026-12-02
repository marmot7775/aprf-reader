// Shared by the page's own tests (web/test/*.test.js, run with
// node --test "web/test/*.test.js"). Everything here is made up: example.com
// names and counts, no real report.
'use strict';
const APRF = require('../src/aprf.js');

const DAY = 86400;
const START = 1790812800; // 2026-10-01 00:00:00 UTC

// One report for day N (0 is 2026-10-01); header fields override the defaults
function rep(day, body, header) {
  const start = START + day * DAY;
  return {
    header: Object.assign({ version: 1, source: 'P', dkim_domain: 'example.com', dkim_selector: 's1',
      report_start: start, report_end: start + DAY - 1, sdi_used: 'N/A' }, header || {}),
    body: body === undefined ? [{ classification: { inbox: 1000 } }] : body,
  };
}

const utf8 = (text) => new TextEncoder().encode(text);
// A file as the page hands it to the reader: text, bytes, or a value written as JSON
const file = (name, value) => ({ name, bytes: value instanceof Uint8Array ? value : utf8(typeof value === 'string' ? value : JSON.stringify(value)) });
const load = (...files) => APRF.load(APRF.sortFiles(files));
const read = async (...files) => APRF.toDict(await load(...files));

module.exports = { APRF, DAY, START, rep, utf8, file, load, read };
