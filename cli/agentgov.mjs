#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PROFILES } from './profiles.mjs';
import { CLAUDE_ONLY_RULES, isGenerated, renderRule } from './render.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version: VERSION } = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
const GENERATOR = 'agentgov';
const STATE_FILE = join('.claude', 'governance.json');
// Read by the SessionStart hook of the Claude Code plugin to name the active stack.
const PLUGIN_MARKER_FILE = '.claude-governance';
const SOURCE_DIRS = [join('.claude', 'rules'), join('.claude', 'architecture')];
const SOURCE_FILES = ['CLAUDE.md', 'CLAUDE.local.md.example', 'dev-level.md'];

const USAGE = `agentgov ${VERSION}

Usage:
  agentgov list                                     List the available stacks and tools
  agentgov init [dir] [--stack <id>] [--tools <a,b>] [--force]
                                                    Install a stack's governance into a project
  agentgov update [dir]                             Refresh the managed rules and re-render each
                                                    tool's files from your CLAUDE.md and rules

Tools: ${Object.keys(PROFILES).join(', ')} (default: all)`;

class CliError extends Error {}

function stacks() {
  return readdirSync(PACKAGE_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(PACKAGE_ROOT, entry.name, 'govbuild.json')))
    .map((entry) => entry.name)
    .sort();
}

function manifestOf(stack) {
  return JSON.parse(readFileSync(join(PACKAGE_ROOT, stack, 'govbuild.json'), 'utf8'));
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** The files a stack installs, each flagged managed when the package owns it rather than the project. */
function stackFiles(stack, tools) {
  const stackDir = join(PACKAGE_ROOT, stack);
  const rules = manifestOf(stack).rules ?? {};
  const dirs = [...SOURCE_DIRS, ...tools.flatMap((tool) => PROFILES[tool].stackDirs ?? [])];
  const paths = [
    ...SOURCE_FILES.map((file) => join(stackDir, file)).filter((path) => existsSync(path)),
    ...dirs.flatMap((dir) => walk(join(stackDir, dir))),
  ];
  return paths.map((path) => {
    const rel = relative(stackDir, path);
    const ruleName = rel.startsWith(join('.claude', 'rules') + sep) ? basename(rel) : null;
    const managed = ruleName !== null && rules[ruleName] !== undefined && !rules[ruleName].own;
    return { rel, source: path, managed };
  });
}

function write(target, rel, content, report) {
  const path = join(target, rel);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (current === content) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  report.push(`${current === null ? 'created' : 'updated'} ${rel}`);
}

/** Write a rendered file, leaving alone a file of the same name the project wrote itself. */
function writeRendered(target, rel, content, force, report) {
  const path = join(target, rel);
  if (!force && existsSync(path) && !isGenerated(readFileSync(path, 'utf8'))) {
    report.push(`kept    ${rel} (not generated: pass --force to replace it)`);
    return;
  }
  write(target, rel, content, report);
}

/** Write one file per rule in the profile's folder, and remove the ones whose rule is gone. */
function renderRules(target, { dir, extension, frontmatter }, force, report) {
  const rulesDir = join(target, '.claude', 'rules');
  const ruleNames = existsSync(rulesDir)
    ? readdirSync(rulesDir).filter((name) => name.endsWith('.md') && !CLAUDE_ONLY_RULES.includes(name)).sort()
    : [];
  for (const name of ruleNames) {
    const text = readFileSync(join(rulesDir, name), 'utf8');
    const out = join(dir, name.replace(/\.md$/, extension));
    writeRendered(target, out, renderRule(text, `.claude/rules/${name}`, GENERATOR, frontmatter), force, report);
  }
  const outDir = join(target, dir);
  for (const name of existsSync(outDir) ? readdirSync(outDir) : []) {
    const path = join(outDir, name);
    const rule = name.slice(0, -extension.length) + '.md';
    if (name.endsWith(extension) && !ruleNames.includes(rule) && isGenerated(readFileSync(path, 'utf8'))) {
      rmSync(path);
      report.push(`removed ${relative(target, path)} (its rule file is gone)`);
    }
  }
}

function renderAdapters(target, tools, force, report) {
  const claudeMd = join(target, 'CLAUDE.md');
  for (const { rules, file } of tools.map((tool) => PROFILES[tool])) {
    if (rules) renderRules(target, rules, force, report);
    if (file && existsSync(claudeMd)) {
      writeRendered(target, file.path, file.render(readFileSync(claudeMd, 'utf8'), GENERATOR), force, report);
    }
  }
}

function ensureGitignored(target, entry, report) {
  const path = join(target, '.gitignore');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (current.split('\n').some((line) => line.trim() === entry)) return;
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  writeFileSync(path, `${current}${separator}${entry}\n`);
  report.push(`updated .gitignore (+ ${entry})`);
}

function readState(target) {
  const path = join(target, STATE_FILE);
  if (!existsSync(path)) {
    throw new CliError(`no governance installed in ${target}: run \`agentgov init\` first`);
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeState(target, state, report) {
  write(target, STATE_FILE, JSON.stringify(state, null, 2) + '\n', report);
}

function parseTools(value) {
  const tools = value.split(',').map((tool) => tool.trim()).filter(Boolean);
  const unknown = tools.filter((tool) => !(tool in PROFILES));
  if (unknown.length || !tools.length) {
    throw new CliError(`unknown tool(s) ${unknown.join(', ') || '(none)'}: choose from ${Object.keys(PROFILES).join(', ')}`);
  }
    const unique = [...new Set(tools)];
  // Gemini CLI reads GEMINI.md, which imports AGENTS.md, so it needs the agents profile too.
  if (unique.includes('gemini') && !unique.includes('agents')) unique.push('agents');
  return unique;
}


async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function chooseStack(given) {
  const available = stacks();
  if (given) {
    if (!available.includes(given)) {
      throw new CliError(`unknown stack '${given}': choose from ${available.join(', ')}`);
    }
    return given;
  }
  if (!process.stdin.isTTY) throw new CliError('--stack is required when not run interactively');
  available.forEach((stack, index) => console.log(`  ${index + 1}. ${stack}`));
  const answer = await ask('Stack (number or id): ');
  const stack = available[Number(answer) - 1] ?? answer;
  return chooseStack(stack);
}

async function chooseTools(given) {
  if (given) return parseTools(given);
  if (!process.stdin.isTTY) return Object.keys(PROFILES);
  Object.entries(PROFILES).forEach(([tool, { description }]) => console.log(`  ${tool.padEnd(8)} ${description}`));
  const answer = await ask(`Tools [${Object.keys(PROFILES).join(',')}]: `);
  return parseTools(answer || Object.keys(PROFILES).join(','));
}

async function init(target, options) {
  if (existsSync(join(target, STATE_FILE)) && !options.force) {
    const { stack } = readState(target);
    throw new CliError(`already initialized with stack '${stack}': run \`agentgov update\`, or init --force to reinstall`);
  }
  const stack = await chooseStack(options.stack);
  const tools = await chooseTools(options.tools);
  const report = [];

  for (const { rel, source } of stackFiles(stack, tools)) {
    if (existsSync(join(target, rel)) && !options.force) {
      report.push(`kept    ${rel} (already exists: pass --force to replace it)`);
      continue;
    }
    write(target, rel, readFileSync(source, 'utf8'), report);
  }
  if (tools.includes('claude')) write(target, PLUGIN_MARKER_FILE, `${stack}\n`, report);
  ensureGitignored(target, 'CLAUDE.local.md', report);
  renderAdapters(target, tools, options.force, report);
  writeState(target, { stack, tools, version: VERSION }, report);

  console.log(report.join('\n'));
  console.log(`
agentgov ${VERSION} installed: stack ${stack}, tools ${tools.join(', ')}.

Next:
  1. Fill in CLAUDE.md and .claude/architecture/ for your project.
  2. Copy CLAUDE.local.md.example to CLAUDE.local.md for personal overrides (it is git-ignored).
  3. Edit CLAUDE.md and .claude/rules/, then run \`agentgov update\`: AGENTS.md and
     .github/instructions/ are rendered from them and must not be edited by hand.`);
}

function update(target) {
  const state = readState(target);
  const report = [];
  // Only the managed rules belong to the package: every other file is the project's once installed,
  // so one the project deleted stays deleted.
  for (const { rel, source, managed } of stackFiles(state.stack, state.tools)) {
    if (managed) write(target, rel, readFileSync(source, 'utf8'), report);
  }
  renderAdapters(target, state.tools, false, report);
  writeState(target, { ...state, version: VERSION }, report);
  console.log(report.length ? report.join('\n') : 'already up to date');
}

function list() {
  console.log('Stacks:');
  stacks().forEach((stack) => console.log(`  ${stack}`));
  console.log('\nTools:');
  Object.entries(PROFILES).forEach(([tool, { description }]) => console.log(`  ${tool.padEnd(8)} ${description}`));
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      stack: { type: 'string' },
      tools: { type: 'string' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  const [command, dir = '.'] = positionals;
  if (values.version) return console.log(VERSION);
  if (values.help || !command) return console.log(USAGE);

  const target = resolve(dir);
  switch (command) {
    case 'list':
      return list();
    case 'init':
      return init(target, values);
    case 'update':
      return update(target);
    default:
      throw new CliError(`unknown command '${command}'\n\n${USAGE}`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  if (!(error instanceof CliError) && error.code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw error;
  console.error(`error: ${error.message}`);
  process.exitCode = 2;
});
