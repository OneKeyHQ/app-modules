import { readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const skills = '.skillshare/skills';

export function validateAgentContext(directory) {
  const root = realpathSync(directory);
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const { scripts } = JSON.parse(read('package.json'));
  const errors = [];
  const check = (ok, message) => {
    if (!ok) errors.push(message);
  };

  function checkDocument(file) {
    const text = read(file);
    for (const [, command] of text.matchAll(
      /\byarn\s+(?:run\s+)?([\w-]+:[\w:-]+)/g,
    )) {
      check(
        Object.hasOwn(scripts, command),
        `${file} references missing script ${command}`,
      );
    }
    for (const [, link] of text.matchAll(/\]\(([^\s)#]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:\/\//.test(link)) continue;
      try {
        const dest = realpathSync(resolve(root, dirname(file), link));
        check(
          !relative(root, dest).split(sep).includes('..'),
          `${file} links outside the repository`,
        );
      } catch {
        errors.push(`${file} has broken link ${link}`);
      }
    }
    return text;
  }

  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    const text = checkDocument(file);
    check(Buffer.byteLength(text) <= 5000, `${file} exceeds 5000 bytes`);
    if (file === 'CLAUDE.md')
      check(/^@AGENTS\.md$/m.test(text), 'CLAUDE.md must import AGENTS.md');
  }
  checkDocument('.claude/commands/commit.md');
  for (const client of ['.agents', '.claude']) {
    const target = readlinkSync(join(root, client, 'skills'));
    check(target === `../${skills}`, `${client} must use the shared skills`);
  }

  const entries = readdirSync(join(root, skills), { withFileTypes: true });
  check(entries.length <= 40, 'More than 40 skills');
  let descriptionChars = 0;
  for (const entry of entries) {
    const dir = join(skills, entry.name);
    if (!entry.isDirectory()) {
      errors.push(`Expected skill directory at ${dir}`);
      continue;
    }
    const source = checkDocument(join(dir, 'SKILL.md'));
    const match = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(source);
    if (!match) {
      errors.push(`${dir} lacks YAML front matter`);
      continue;
    }
    const meta = parse(match[1]);
    check(meta.name === entry.name, `${dir} has mismatched name`);
    check(
      typeof meta.description === 'string' &&
        meta.description.trim() &&
        meta.description.length <= 160,
      `${dir} needs a description of 1 to 160 characters`,
    );
    descriptionChars += meta.description?.length || 0;
    check(
      source.slice(match[0].length).trimEnd().split('\n').length <= 500,
      `${dir} exceeds 500 lines`,
    );
    const agent = parse(read(join(dir, 'agents/openai.yaml')));
    check(
      meta['disable-model-invocation'] === true &&
        agent.policy?.allow_implicit_invocation === false,
      `${dir} must require explicit invocation in both clients`,
    );
    for (const ref of source.matchAll(/\]\((references\/[^)#]+\.md)\)/g)) {
      if (!ref[1].includes('..')) checkDocument(join(dir, ref[1]));
    }
  }
  check(descriptionChars <= 4500, 'Skill descriptions exceed 4500 characters');
  return errors;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const errors = validateAgentContext(process.cwd());
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Agent instructions and shared review skills passed.');
  }
}
