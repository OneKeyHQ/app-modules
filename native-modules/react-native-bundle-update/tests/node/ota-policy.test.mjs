import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  downloadRecovery,
  reconstructionRecovery,
  requiresFull,
  shouldUseDiff,
} from '../../lib/module/node/otaPolicy.generated.js';

test('compiled desktop policy agrees with the Lean interpreter', () => {
  const fixture = new URL('../fixtures/ota-policy.tsv', import.meta.url);
  const rows = readFileSync(fixture, 'utf8').trimEnd().split(/\r?\n/).slice(1);
  assert.equal(rows.length, 88);
  for (const row of rows) {
    const [code, status, cancelled, rejected, download, , reconstruction] =
      row.split('\t');
    const interrupted = cancelled === 'true';
    assert.equal(
      downloadRecovery(code, Number(status), interrupted),
      download,
      row
    );
    assert.equal(
      reconstructionRecovery(code, rejected === 'true', interrupted),
      reconstruction,
      row
    );
  }
});

test('compiled selection agrees with all Lean input combinations', () => {
  const fixture = new URL('../fixtures/ota-selection.tsv', import.meta.url);
  const rows = readFileSync(fixture, 'utf8').trimEnd().split(/\r?\n/).slice(1);
  assert.equal(rows.length, 32);
  for (const row of rows) {
    const [eligible, present, forced, session, persisted, diff, full] = row
      .split('\t')
      .map((value) => value === 'true');
    assert.equal(
      shouldUseDiff(eligible, present, forced, session, persisted),
      diff,
      row
    );
    assert.equal(requiresFull(session, persisted), full, row);
  }
});
