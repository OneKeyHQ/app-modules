import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { validateAgentContext } from './agent-context.mjs';

test('rejects oversized instructions, broken links, stale commands and invocation drift', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agents-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of [
    'AGENTS.md',
    'CLAUDE.md',
    '.agents/skills',
    '.claude/skills',
    '.claude/commands/commit.md',
    '.skillshare/skills',
    'package.json',
    'docs/NATIVE_MODULE_DEVELOPMENT.md',
    'docs/RELEASE.md',
  ]) {
    cpSync(resolve(import.meta.dirname, '../..', path), join(root, path), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  assert.deepEqual(validateAgentContext(root), []);
  writeFileSync(
    join(root, 'AGENTS.md'),
    'yarn bogus:script [missing](oops.md)\n' + 'a'.repeat(5000),
  );
  writeFileSync(
    join(root, '.skillshare/skills/1k-code-review-pr/agents/openai.yaml'),
    'policy:\n  allow_implicit_invocation: true\n',
  );
  const errors = validateAgentContext(root).join('\n');
  assert.match(errors, /bogus:script/);
  assert.match(errors, /broken link/);
  assert.match(errors, /exceeds 5000/);
  assert.match(errors, /explicit invocation/);
});
