import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { collectDiffStats, evaluateAmplification } from './check-bloat.mjs';

test('evaluateAmplification avoids false zero-baseline trigger on deletion-heavy refactor PRs', () => {
  // PR #14911-like refactor: pre-review diff deleted more lines than it added (origNet <= 0),
  // followed by +219/-36 (net +183) follow-up additions.
  const deletionHeavy = evaluateAmplification({
    origNet: -500,
    origAdded: 400,
    origDeleted: 900,
    fixAdded: 219,
    fixDeleted: 36,
    fixNet: 183,
  });
  assert.equal(deletionHeavy.origNet, 0);
  assert.equal(deletionHeavy.baselineScale, 900);
  assert.equal(deletionHeavy.amplificationRatio, 0.203);
  assert.equal(deletionHeavy.triggered, false);

  // True zero-baseline PR (0 original target-code lines) still triggers when growth is large and low-deletion.
  const trueZero = evaluateAmplification({
    origNet: 0,
    origAdded: 0,
    origDeleted: 0,
    fixAdded: 200,
    fixDeleted: 10,
    fixNet: 190,
  });
  assert.equal(trueZero.amplificationRatio, null);
  assert.equal(trueZero.triggered, true);
});

test('collectDiffStats counts target source files even when .gitattributes marks them binary', () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-bloat-attr-'));
  const prevCwd = process.cwd();
  const git = (args) =>
    execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' });
  try {
    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    fs.mkdirSync(path.join(repoDir, 'packages/kit/src'), { recursive: true });
    const targetFile = 'packages/kit/src/sample.ts';
    fs.writeFileSync(path.join(repoDir, targetFile), 'export const a = 1;\n');
    git(['add', '.']);
    git(['commit', '-qm', 'base']);

    fs.writeFileSync(path.join(repoDir, '.gitattributes'), '*.ts binary\n');
    fs.writeFileSync(
      path.join(repoDir, targetFile),
      'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    );
    git(['add', '.']);
    git(['commit', '-qm', 'binary-attr-change']);

    process.chdir(repoDir);
    const stats = collectDiffStats('HEAD~1', 'HEAD');
    assert.equal(stats.added, 2);
    assert.equal(stats.deleted, 0);
    assert.equal(stats.entries.length, 1);
    assert.equal(stats.entries[0].file, targetFile);
  } finally {
    process.chdir(prevCwd);
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('native churn counts, test and generated code are excluded, only live JS state counts', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-review-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.email=test@example.com',
    '-c',
    'user.name=Test',
    'commit',
    '-qm',
    'base',
    '--allow-empty',
  );
  for (const file of [
    'Bridge.kt',
    'Bridge.swift',
    'Bridge.mm',
    'Bridge.cpp',
    'bridge.rs',
    'tests/sample.rs',
    'BridgeTests.swift',
    'BridgeTest.kt',
    'nitrogen/generated/Bridge.cpp',
  ]) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), '// useRef()\n'.repeat(30));
  }
  fs.writeFileSync(
    path.join(cwd, 'foo.tsx'),
    [
      'const literal = "useState()"; // useRef()',
      'const template = `useRef() ${useRef()}`;',
      'const label = <span>useState()</span>;',
      'const flag = useState<boolean>(false);',
    ].join('\n'),
  );
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        path.resolve(import.meta.dirname, 'check-bloat.mjs'),
        '--since',
        'HEAD',
        '--json',
        '--warn-only',
      ],
      { cwd, encoding: 'utf8' },
    ),
  );
  assert.equal(report.amplification.fixAdded, 154);
  assert.equal(report.stateFlags.netStateFlags, 2);
  assert.equal(report.verdict, 'REFACTOR_REQUIRED');
});

test('the CLI still runs from a symlinked runner directory', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-cli-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const link = path.join(cwd, 'scripts');
  fs.symlinkSync(import.meta.dirname, link, 'dir');
  const output = execFileSync(
    process.execPath,
    [path.join(link, 'check-bloat.mjs'), '--help'],
    { encoding: 'utf8' },
  );
  assert.match(output, /Usage: node development\/scripts\/check-bloat/);
});
