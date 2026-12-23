import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  cpSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { flowModel } from '../../tla-decision-codegen/lib/export.js';
import { witnesses } from '../../tla-decision-codegen/lib/flow.js';
import {
  compileTypeScript,
  run,
} from '../../tla-decision-codegen/lib/runner.js';
import { commands, readTable } from '../../tla-decision-codegen/lib/table.js';

const source = resolve('formal/UpdatePolicy.tla');
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'update-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the sparse artifact admits only external commands and rebuilds offline', (t) => {
  const dir = scratch(t);
  const name = 'UpdatePolicyDecisions';
  const file = resolve('src/policy/generated', name + '.json');
  const table = readTable(readFileSync(file, 'utf8'));
  assert.deepEqual(commands(table), [
    'Accept',
    'AutoEnabled',
    'Cancel',
    'Check',
    'InstallNow',
    'Refresh',
    'RetryDue',
    'Startup',
    'Withdraw',
  ]);
  assert.deepEqual(table.table.Completed, {});
  assert.ok(table.states.length * table.events.length > 512);
  run(dir, process.execPath, [
    resolve('../tla-decision-codegen/lib/cli.js'),
    'build',
    file,
    '--kotlin-package',
    'com.onekey.appupdate.policy',
    '--out',
    dir,
  ]);
  writeFileSync(
    join(dir, 'Forged.ts'),
    'import {Event,Machine} from "./UpdatePolicyDecisions"; declare const m: Machine; void m.send(Event.Active);'
  );
  assert.throws(
    () => compileTypeScript(dir, 'Forged.ts'),
    /not assignable to parameter of type 'Command'/
  );
  for (const ext of ['.ts', '.swift', '.kt'])
    assert.deepEqual(
      readFileSync(join(dir, name + ext)),
      readFileSync(resolve('src/policy/generated', name + ext))
    );
});

test('automatic paths cover product outcomes through real command boundaries', (t) => {
  const graph = flowModel(source, 'UpdatePolicy', scratch(t));
  assert.equal(graph.monitored, true);
  const { scripts, cycles } = witnesses(graph);
  assert.equal(cycles, 0);
  const done = scripts.filter((s) => s.trace.endsWith('/D:Completed'));
  for (const result of [
    'Manual',
    'Force',
    'AutoOff',
    'Silent',
    'Seamless',
    'ManualDesktop',
    'Store',
    'EmptyCustom',
    'BundleOlder',
    'OlderCustom',
    'BaseMissing',
    'IncompatiblePatch',
    'Busy',
    'Available',
  ]) {
    assert.ok(
      done.some((s) => s.input.split(' ').includes(result)),
      'no completion through ' + result
    );
  }
  assert.ok(
    done.some((s) =>
      s.input.includes(
        'IncompatiblePatch Persisted Downloaded Fetched SignatureValid PackageValid'
      )
    )
  );
  assert.ok(
    done.some(
      (s) =>
        s.input.includes('RetryDue') && s.input.includes('Transient Available')
    )
  );
  assert.ok(
    done.some(
      (s) =>
        /Check,Startup /.test(s.input) &&
        s.trace.includes('/D:Pending') &&
        s.input.includes(' Silent ')
    )
  );
  assert.ok(
    done.some((s) =>
      /Allowed!\/L\d+:Gate:Allowed\/A\d+:InspectActivation:Busy/.test(s.trace)
    )
  );
  assert.ok(
    scripts.some(
      (s) =>
        s.input.includes('RolledBack') &&
        s.trace.includes(':Quarantine:Busy') &&
        s.trace.endsWith('/D:Stopped')
    )
  );
  for (const result of ['WriteFailed', 'Rejected', 'Exhausted', 'Superseded']) {
    const stops = scripts.filter((s) => s.input.split(' ').includes(result));
    assert.ok(
      stops.length && stops.every((s) => s.trace.endsWith('/D:Stopped'))
    );
  }
});

for (const [label, from, to, expected] of [
  [
    'skipping the fallback receipt',
    'BaseMissing |-> Fallback',
    'BaseMissing |-> Full',
    /Full download without authorization/,
  ],
  [
    'reapplying an interrupted switch',
    'RevalidateAndApply |-> "InspectActivation"',
    'RevalidateAndApply |-> "RevalidateAndApply"',
    /Blind handoff replay/,
  ],
  [
    'a busy gate spinning without yielding',
    'Busy |-> Wait("Gate")',
    'Busy |-> Gate',
    /Temporal properties were violated/,
  ],
  [
    'retrying without yielding',
    'Transient |-> Wait("RetryFull")',
    'Transient |-> Select',
    /Temporal properties were violated/,
  ],
  [
    'a stranded nonterminal state',
    'Terminal(s) == s \\in {"Completed","Stopped"}',
    'Terminal(s) == s = "Completed"',
    /Cannot reach a terminal state/,
  ],
]) {
  test('verification rejects ' + label, (t) => {
    const dir = scratch(t);
    const file = join(dir, 'UpdatePolicy.tla');
    const policy = readFileSync(source, 'utf8');
    assert.ok(policy.includes(from));
    writeFileSync(file, policy.replace(from, to));
    assert.throws(
      () => witnesses(flowModel(file, 'UpdatePolicy', dir)),
      expected
    );
  });
}

test('simulated receipts reconcile lost fallback and installation acknowledgements', (t) => {
  const dir = scratch(t);
  cpSync('formal/demo.ts', join(dir, 'formal/demo.ts'));
  cpSync('src/policy/generated', join(dir, 'src/policy/generated'), {
    recursive: true,
  });
  compileTypeScript(dir, 'formal/demo.ts');
  assert.equal(
    run(dir, process.execPath, ['formal/demo.js']).trim(),
    'Pending Confirm Completed 1 1'
  );
});

test('packed policy needs no React, Nitro or native host', (t) => {
  const dir = scratch(t);
  const root = join(dir, 'node_modules/@onekeyfe/react-native-app-update');
  mkdirSync(root, { recursive: true });
  const archive = run(process.cwd(), 'npm', [
    'pack',
    '--silent',
    '--ignore-scripts',
    '--pack-destination',
    dir,
  ]).trim();
  run(dir, 'tar', ['-xzf', archive, '--strip-components=1', '-C', root]);
  assert.equal(
    readFileSync(join(root, 'formal/UpdatePolicy.tla'), 'utf8'),
    readFileSync(source, 'utf8')
  );
  for (const ext of ['swift', 'kt']) {
    const file = 'src/policy/generated/UpdatePolicyDecisions.' + ext;
    assert.deepEqual(readFileSync(join(root, file)), readFileSync(file));
  }
  writeFileSync(
    join(dir, 'consumer.mjs'),
    `
    import assert from 'node:assert/strict';
    import { destination, Event as E, State as S, Machine } from '@onekeyfe/react-native-app-update/policy';
    assert.equal(new Machine({}).state, S.Assess);
    assert.equal(destination(S.ForcedStore, E.Cancel), S.ForcedStore);
    assert.equal(destination(S.Store, E.Cancel), S.Stopped);
    assert.equal(destination(S.OptIn, E.AutoEnabled), S.Artifact);
    assert.equal(destination(S.Ready, E.Seamless), S.Queue);
    assert.equal(destination(S.Cold, E.InstallNow), S.Cold);
    assert.equal(destination(S.StartupCheck, E.PreApplied), S.Confirm);
    assert.equal(destination(S.StartupCheck, E.BootFailed), S.Stopped);
    assert.equal(destination(S.Missing, E.OlderCustom), S.Confirm);
    assert.equal(destination(S.Confirm, E.NotStarted), S.Deferred);
    assert.equal(destination(S.Confirm, E.Withdrawn), S.Stopped);
    assert.equal(destination(S.Confirm, E.RestartFailed), S.Restart);
    assert.equal(destination(S.RetryVerify, E.Available), S.FullSignature);
    assert.equal(destination(S.Transport, E.SessionOnly), S.Full);
    assert.equal(destination(S.Fallback, E.WriteFailed), S.Stopped);
    assert.equal(destination(S.Build, E.Rejected), S.Stopped);
    assert.equal(destination(S.Pending, E.Replaced), S.Stopped);
    assert.equal(destination(S.Pending, E.InProgress), S.Pending);
  `
  );
  run(dir, process.execPath, ['consumer.mjs']);
});
