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

// A zip of stored members: [[name, bytes, method]]. A method other than 0 is only written
// into the headers, to stand for a member packed some way the reader does not unpack.
function zip(members) {
  const zlib = require('node:zlib');
  const locals = []; const central = [];
  let at = 0;
  for (const [name, bytes, method] of members) {
    const n = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6); head.writeUInt16LE(method || 0, 8);
    head.writeUInt32LE(zlib.crc32(bytes), 14); head.writeUInt32LE(bytes.length, 18); head.writeUInt32LE(bytes.length, 22); head.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6);
    head.copy(dir, 8, 6, 30);
    dir.writeUInt32LE(at, 42);
    locals.push(head, n, Buffer.from(bytes));
    central.push(dir, n);
    at += 30 + n.length + bytes.length;
  }
  const size = central.reduce((t, b) => t + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, ...central, end]));
}

// A report email as text: multipart/report with the report attached as application/json.
// subject and filename are written into the headers exactly as given.
function eml(report, subject, filename, extra) {
  return ['From: aprf-noreply@example.net', 'Subject: ' + subject, 'MIME-Version: 1.0',
    'Content-Type: multipart/report; boundary="frontier"', '', '--frontier', 'Content-Type: text/plain', '', 'Report attached.',
    '--frontier', 'Content-Type: application/json', 'Content-Disposition: attachment; ' + (extra || 'filename="' + filename + '"'), '',
    JSON.stringify(report), '--frontier--', ''].join('\n');
}

module.exports = { zip, eml,  APRF, DAY, START, rep, utf8, file, load, read };
