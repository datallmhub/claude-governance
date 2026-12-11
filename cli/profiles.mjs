import { join } from 'node:path';

import { marker, renderAgentsMd } from './render.mjs';
/**
 * How each agent loads the rules. Supporting a new agent means adding one profile here.
 *
 * - description: shown by `agentgov list` and the interactive prompt.
 * - rules:       one file per `.claude/rules/*.md` file, written to `dir` with `extension`.
 *                `frontmatter(paths)` receives the rule's glob list (empty when it applies
 *                everywhere) and returns the YAML lines the agent reads to scope the rule,
 *                or null for no frontmatter.
 * - file:        one file rendered from the project's CLAUDE.md by `render(claudeMd, generator)`.
 * - stackDirs:   folders of the stack copied into the project at init.
 */
export const PROFILES = {
  claude: {
    description: 'Claude Code: CLAUDE.md, .claude/rules/ and .claude/commands/',
    stackDirs: [join('.claude', 'commands')],
  },
  copilot: {
    description: 'GitHub Copilot: .github/instructions/*.instructions.md',
    rules: {
      dir: join('.github', 'instructions'),
      extension: '.instructions.md',
      frontmatter: (paths) => `applyTo: ${JSON.stringify(paths.length ? paths.join(', ') : '**')}`,
    },
  },
  agents: {
    description: 'AGENTS.md: Codex, Cursor, Junie, Amp, OpenCode and other agents',
    file: {
      path: 'AGENTS.md',
      render: (claudeMd, generator) => renderAgentsMd(claudeMd, 'CLAUDE.md', generator),
    },
  },
  gemini: {
    description: 'Gemini CLI: GEMINI.md (imports AGENTS.md)',
    file: {
      path: 'GEMINI.md',
      render: (_claudeMd, generator) => `${marker('AGENTS.md', generator)}\n\n@./AGENTS.md\n`,
    },
  },

};
