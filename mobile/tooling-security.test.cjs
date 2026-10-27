const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');
const expoRequire = createRequire(require.resolve('expo/package.json'));
const cliRoot = path.dirname(expoRequire.resolve('@expo/cli/package.json'));
const { PluginSchema, DevToolsPluginOutputSchema } = require(path.join(cliRoot, 'build/src/start/server/DevToolsPlugin.schema.js'));
const { createMCPDevToolsExtensionSchema } = require(path.join(cliRoot, 'build/src/start/server/createMCPDevToolsExtensionSchema.js'));

test('Expo CLI plugin validation stays compatible with patched Zod', () => {
  const plugin = { packageName: 'fixture', packageRoot: '/fixture', cliExtensions: {
    description: 'fixture commands', entryPoint: 'index.js', commands: [{ name: 'inspect', title: 'Inspect fixture',
      environments: ['cli', 'mcp'], parameters: [{ name: 'count', type: 'number' }] }],
  } };
  assert.equal(PluginSchema.safeParse(plugin).success, true);
  assert.equal(PluginSchema.safeParse({ ...plugin, cliExtensions: { ...plugin.cliExtensions, commands: [] } }).success, false);
  const command = createMCPDevToolsExtensionSchema(plugin);
  assert.equal(command.safeParse({ command: 'inspect', count: 2 }).success, true);
  assert.equal(command.safeParse({ command: 'inspect', count: 'bad' }).success, false);
  assert.equal(command.safeParse({ command: 'inspect', unexpected: true }).success, false);
  assert.equal(DevToolsPluginOutputSchema.safeParse([{ type: 'text', text: 'fixture', level: 'info' }]).success, true);
  assert.equal(DevToolsPluginOutputSchema.safeParse([{ type: 'audio', url: false }]).success, false);
});
