import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const example = new URL('../examples/revised-workshop.json', import.meta.url);
const cli = fileURLToPath(new URL('../fanout.mjs', import.meta.url));
function run(change = () => {}) {
  const snapshot = JSON.parse(readFileSync(example, 'utf8'));
  change(snapshot);
  const dir = mkdtempSync(join(tmpdir(), 'fanout-test-'));
  try {
    const file = join(dir, 'snapshot.json');
    writeFileSync(file, JSON.stringify(snapshot));
    const result = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
    return { code: result.status, stderr: result.stderr, report: result.stdout && JSON.parse(result.stdout) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('demo distinguishes on-time, late, overdue and pending rules', () => {
  const r = run();
  assert.equal(r.code, 1);
  assert.deepEqual(r.report.totals, {met: 1, late: 1, overdue: 1, pending: 1});
  assert.deepEqual(r.report.findings, [{type:'revision_drift',messageId:'event-page',audience:'attendees',channel:'event-page',communicated:true}]);
});
test('server delivery does not count as human acknowledgement', () => {
  const r = run();
  assert.equal(r.report.coverage.find(x => x.audience === 'volunteers').status, 'overdue');
});
test('acknowledgement before cutoff, freshness and corrected content clear all rules', () => {
  const r = run(s => {
    s.messages.find(x => x.id === 'event-page').venue = s.revision.venue;
    s.receipts.find(x => x.id === 'radio-delivery').stage = 'acknowledged';
    s.receipts.find(x => x.id === 'facilities-ack').at = '2026-05-14T10:25:00Z';
  });
  assert.equal(r.code, 0);
  assert.equal(r.report.totals.met, 4);
});
test('future receipts never count as present evidence', () => {
  const r = run(s => { s.asOf = '2026-05-14T10:20:00Z'; });
  assert.equal(r.report.coverage.find(x => x.audience === 'facilities').status, 'pending');
});
test('identical receipt replay is counted; conflicting ID is rejected', () => {
  assert.equal(run(s => s.receipts.push({...s.receipts[0]})).report.duplicates, 1);
  const r = run(s => s.receipts.push({...s.receipts[0], stage:'failed'}));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /conflicting duplicate/);
});
test('output is stable under input ordering', () => {
  assert.deepEqual(run(s => { for (const k of ['rules','messages','receipts']) s[k].reverse(); }).report, run().report);
});
test('unplanned routes stay separate from rules', () => {
  const r = run(s => { s.messages[0].channel = 'website'; });
  assert.equal(r.report.coverage.find(x => x.channel === 'email').status, 'overdue');
  assert.ok(r.report.findings.some(x => x.type === 'unplanned_channel'));
});
test('pre-change historic transmissions are allowed; delayed sends are flagged', () => {
  const r = run(s => {
    s.messages[3].plannedAt = '2026-05-14T09:10:00Z';
    s.receipts[2].at = '2026-05-14T09:20:00Z';
  });
  assert.deepEqual(r.report.findings, []);
  const delayed = run(s => { s.messages[3].plannedAt = '2026-05-14T09:10:00Z'; });
  assert.equal(delayed.report.findings[0].type, 'revision_drift');
});
test('malformed dates and orphaned receipts are input errors', () => {
  assert.equal(run(s => { s.asOf = '2026-02-30T10:20:00Z'; }).code, 2);
  assert.match(run(s => { s.receipts[0].messageId = 'missing'; }).stderr, /unknown message/);
});
