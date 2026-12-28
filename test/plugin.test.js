import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config.js';

const manifest = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'kimi.plugin.json'), 'utf8'));
const market = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'marketplace.json'), 'utf8'));

test('Kimi plugin manifest points to existing plugin-local components', () => {
  assert.equal(manifest.name, 'car-manual-rag');
  assert.equal(manifest.skills, './skills/');
  for (const server of Object.values(manifest.mcpServers)) {
    assert.ok(!server.url, 'repository plugin must not require a separately hosted HTTP MCP server');
    assert.ok(server.command);
    for (const arg of server.args || []) {
      if (arg.startsWith('./')) assert.ok(fs.existsSync(path.join(PROJECT_ROOT, arg)), `missing ${arg}`);
    }
    if (server.cwd) assert.equal(server.cwd, './');
  }
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'skills', 'car-manual-rag', 'SKILL.md')));
});

test('marketplace is Kimi v2 and exposes the plugin only to desktop clients', () => {
  assert.equal(market.version, '2');
  const entry = market.plugins.find((item) => item.id === manifest.name);
  assert.ok(entry);
  assert.deepEqual(entry.clients, ['desktop']);
  assert.equal(entry.source, 'https://github.com/Huzzzy/car-manual-rag');
});

test('standalone .mcp.json and config examples are available independently of Kimi', () => {
  const projectMcp = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, '.mcp.json'), 'utf8'));
  const generic = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'config-examples', 'mcpServers.json'), 'utf8'));
  assert.ok(projectMcp.mcpServers['car-manual-rag']);
  assert.match(projectMcp.mcpServers['car-manual-rag'].args[0], /\$\{CLAUDE_PROJECT_DIR\}/);
  assert.match(generic.mcpServers['car-manual-rag'].args[0], /<PROJECT_ROOT>/);
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, 'config-examples', 'codex.config.toml')));
});
