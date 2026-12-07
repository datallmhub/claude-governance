import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PROFILES } from '../profiles.mjs';
import { CLAUDE_ONLY_RULES, isGenerated, parsePaths, splitFrontmatter } from '../render.mjs';

// Every profile is checked here, so a new agent only needs its own profile to be covered.
const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'agentgov.mjs');
const STACK = 'java-react';

for (const [id, profile] of Object.entries(PROFILES)) {
  test(`${id}: the profile is complete`, () => {
    assert.equal(typeof profile.description, 'string');
    if (profile.rules) {
      const { dir, extension, frontmatter } = profile.rules;
      assert.equal(typeof dir, 'string');
      assert.match(extension, /^\.[\w.]+$/);
      for (const paths of [[], ['backend/src/**/*.java', 'infra/**/*']]) {
        const lines = frontmatter(paths);
        assert.ok(lines === null || (typeof lines === 'string' && !lines.includes('---')), `${id} frontmatter`);
      }
    }
    if (profile.file) {
      assert.equal(typeof profile.file.path, 'string');
      assert.equal(typeof profile.file.render, 'function');
    }
  });

  if (!profile.rules) continue;

  test(`${id}: init and update render one generated file per rule`, () => {
    const project = mkdtempSync(join(tmpdir(), `agentgov-${id}-`));
    try {
      execFileSync(process.execPath, [CLI, 'init', project, '--stack', STACK, '--tools', id], { stdio: 'pipe' });
      const { dir, extension, frontmatter } = profile.rules;
      const rules = readdirSync(join(project, '.claude', 'rules')).filter((name) => !CLAUDE_ONLY_RULES.includes(name));
      const rendered = readdirSync(join(project, dir)).sort();
      assert.deepEqual(rendered, rules.map((name) => name.replace(/\.md$/, extension)).sort());
      for (const rule of rules) {
        const text = readFileSync(join(project, dir, rule.replace(/\.md$/, extension)), 'utf8');
        const [source] = splitFrontmatter(readFileSync(join(project, '.claude', 'rules', rule), 'utf8'));
        const lines = frontmatter(source ? parsePaths(source) : []);
        assert.equal(splitFrontmatter(text)[0], lines === null ? '' : `---\n${lines}\n---\n`, `${rule} frontmatter`);
        assert.ok(isGenerated(text), `${rule} carries the generated marker`);
      }

      rmSync(join(project, '.claude', 'rules', 'testing.md'));
      execFileSync(process.execPath, [CLI, 'update', project], { stdio: 'pipe' });
      assert.ok(!existsSync(join(project, dir, `testing${extension}`)), 'the file of a deleted rule is removed');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
}
