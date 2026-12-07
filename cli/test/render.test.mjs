import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PROFILES } from '../profiles.mjs';
import { CLAUDE_ONLY_RULES, renderAgentsMd, renderRule } from '../render.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const STACKS = readdirSync(ROOT).filter((name) => existsSync(join(ROOT, name, 'govbuild.json')));

// tools/govctl renders the files committed in each stack: the CLI must render the same bytes.
for (const stack of STACKS) {
  test(`${stack}: renders the same Copilot files as tools/govctl`, () => {
    const rulesDir = join(ROOT, stack, '.claude', 'rules');
    const rules = readdirSync(rulesDir).filter((name) => !CLAUDE_ONLY_RULES.includes(name));
    assert.ok(rules.length > 0);
    for (const name of rules) {
      const expected = readFileSync(
        join(ROOT, stack, '.github', 'instructions', name.replace(/\.md$/, '.instructions.md')), 'utf8');
      const rendered = renderRule(readFileSync(join(rulesDir, name), 'utf8'),
        `${stack}/.claude/rules/${name}`, 'tools/govctl', PROFILES.copilot.rules.frontmatter);
      assert.equal(rendered, expected, name);
    }
  });

  test(`${stack}: renders the same AGENTS.md as tools/govctl`, () => {
    const rendered = renderAgentsMd(
      readFileSync(join(ROOT, stack, 'CLAUDE.md'), 'utf8'), `${stack}/CLAUDE.md`, 'tools/govctl');
    assert.equal(rendered, readFileSync(join(ROOT, stack, 'AGENTS.md'), 'utf8'));
  });
}
