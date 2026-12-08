import { readFileSync } from 'node:fs';

const fail = message => { throw new Error(message); };
const record = (v, where) => v && typeof v === 'object' && !Array.isArray(v) ? v : fail(where + ' must be an object');
const array = (v, where) => Array.isArray(v) ? v : fail(where + ' must be an array');
const str = (v, where) => typeof v === 'string' && v.trim() && v === v.trim() ? v : fail(where + ' must be nonempty and trimmed');
const utc = (v, where) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v) ||
      !Number.isFinite(Date.parse(v)) || new Date(v).toISOString() !== v.replace('Z', '.000Z')) {
    fail(where + ' must be a valid UTC timestamp (YYYY-MM-DDTHH:MM:SSZ)');
  }
  return v;
};
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const pair = (audience, channel) => JSON.stringify([audience, channel]);
const stages = new Set(['queued', 'sent', 'delivered', 'acknowledged', 'failed']);

function audit(raw) {
  const root = record(raw, 'snapshot');
  const asOf = utc(root.asOf, 'asOf');
  const rev = record(root.revision, 'revision');
  const id = str(rev.id, 'revision.id'), venue = str(rev.venue, 'revision.venue');
  const issuedAt = utc(rev.issuedAt, 'revision.issuedAt');
  const startsAt = utc(rev.startsAt, 'revision.startsAt');
  if (issuedAt > asOf || issuedAt > startsAt) fail('revision issuedAt cannot follow asOf or startsAt');
  const rules = new Map();
  for (const item of array(root.rules, 'rules')) {
    const r = record(item, 'rule'), audience = str(r.audience, 'rule.audience');
    const channel = str(r.channel, 'rule.channel'), key = pair(audience, channel);
    if (rules.has(key)) fail('duplicate audience/channel rule: ' + key);
    if (!['delivered', 'acknowledged'].includes(r.required)) fail('rule.required must be delivered or acknowledged');
    const deadline = utc(r.deadline, 'rule.deadline');
    if (deadline < issuedAt || deadline > startsAt) fail('deadline must be between revision issuance and event start');
    rules.set(key, { audience, channel, required: r.required, deadline, proof: null });
  }
  if (!rules.size) fail('at least one coverage rule is required');

  const messages = new Map();
  for (const item of array(root.messages, 'messages')) {
    const m = record(item, 'message'), mid = str(m.id, 'message.id');
    if (messages.has(mid)) fail('duplicate message ID: ' + mid);
    const plannedAt = utc(m.plannedAt, 'message.plannedAt');
    const message = {
      id: mid, plannedAt, audience: str(m.audience, 'message.audience'),
      channel: str(m.channel, 'message.channel'), revisionId: str(m.revisionId, 'message.revisionId'),
      venue: str(m.venue, 'message.venue'), startsAt: utc(m.startsAt, 'message.startsAt'), receipts: []
    };
    messages.set(mid, message);
  }
  const seen = new Map();
  let duplicates = 0;
  for (const item of array(root.receipts, 'receipts')) {
    const r = record(item, 'receipt'), rid = str(r.id, 'receipt.id');
    const messageId = str(r.messageId, 'receipt.messageId');
    if (!messages.has(messageId)) fail('receipt references unknown message: ' + rid);
    const at = utc(r.at, 'receipt.at');
    if (!stages.has(r.stage)) fail('unknown receipt stage: ' + rid);
    const m = messages.get(messageId);
    if (at < m.plannedAt) fail('receipt precedes message plan: ' + rid);
    const fingerprint = JSON.stringify([messageId, r.stage, at]);
    if (seen.has(rid)) {
      if (seen.get(rid) !== fingerprint) fail('conflicting duplicate receipt ID: ' + rid);
      duplicates++;
      continue;
    }
    seen.set(rid, fingerprint);
    if (at <= asOf) m.receipts.push({ id: rid, stage: r.stage, at });
  }

  const findings = [];
  for (const m of [...messages.values()].sort((a, b) => cmp(a.id, b.id))) {
    if (m.plannedAt > asOf) continue;
    const key = pair(m.audience, m.channel), rule = rules.get(key);
    const stale = m.revisionId !== id || m.venue !== venue || m.startsAt !== startsAt || m.plannedAt < issuedAt;
    if (stale) {
      const communicated = m.receipts.some(r => ['sent', 'delivered', 'acknowledged'].includes(r.stage));
      // Historical sends pre-dating the change were correct at that time; only
      // later transmissions of such drafts are a new revision-drift problem.
      if (m.plannedAt >= issuedAt || m.receipts.some(r => r.at >= issuedAt && ['sent', 'delivered', 'acknowledged'].includes(r.stage))) {
        findings.push({ type: 'revision_drift', messageId: m.id, audience: m.audience, channel: m.channel, communicated });
      }
      continue;
    }
    if (!rule) {
      findings.push({ type: 'unplanned_channel', messageId: m.id, audience: m.audience, channel: m.channel });
      continue;
    }
    const eligible = m.receipts
      .filter(r => r.stage === rule.required)
      .sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id))[0];
    if (!eligible) continue;
    const proof = { messageId: m.id, receiptId: eligible.id, at: eligible.at };
    if (!rule.proof || proof.at < rule.proof.at || (proof.at === rule.proof.at &&
        cmp(proof.messageId, rule.proof.messageId) < 0)) rule.proof = proof;
  }
  const coverage = [...rules.values()].sort((a, b) => cmp(pair(a.audience, a.channel), pair(b.audience, b.channel))).map(rule => {
    const status = rule.proof
      ? (rule.proof.at <= rule.deadline ? 'met' : 'late')
      : (asOf >= rule.deadline ? 'overdue' : 'pending');
    return { ...rule, status };
  });
  const totals = { met: 0, late: 0, overdue: 0, pending: 0 };
  for (const rule of coverage) totals[rule.status]++;
  return { asOf, revision: id, totals, duplicates, coverage, findings };
}

try {
  const [file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) fail('usage: node fanout.mjs snapshot.json');
  const report = audit(JSON.parse(readFileSync(file, 'utf8')));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = report.findings.length || report.totals.overdue || report.totals.late ? 1 : 0;
} catch (err) {
  process.stderr.write('venue-change-fanout: ' + err.message + '\n');
  process.exitCode = 2;
}
