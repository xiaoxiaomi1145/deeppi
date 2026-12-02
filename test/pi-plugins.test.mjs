import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONFIG_DIR_NAME, DefaultPackageManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { createPiPlugins } from '../server/pi/plugins.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-plugins-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  const cwd = join(root, 'workspace');
  const selfPkg = join(root, 'deeppi-self');
  const selfExt = join(selfPkg, 'extensions', 'deeppi.ts');
  const thirdPkg = join(root, 'third-plugin');
  const thirdExt = join(thirdPkg, 'extensions', 'hello.ts');
  const standaloneExt = join(root, 'standalone.ts');

  await Promise.all([
    mkdir(agentDir, { recursive: true }),
    mkdir(cwd, { recursive: true }),
    mkdir(join(selfPkg, 'extensions'), { recursive: true }),
    mkdir(join(thirdPkg, 'extensions'), { recursive: true }),
  ]);
  await writeFile(join(selfPkg, 'package.json'), JSON.stringify({ name: 'deeppi', pi: { extensions: ['./extensions'] } }));
  await writeFile(selfExt, 'export default () => {};\n');
  await writeFile(join(thirdPkg, 'package.json'), JSON.stringify({ name: 'third-plugin', pi: { extensions: ['./extensions'] } }));
  await writeFile(thirdExt, 'export default () => {};\n');
  await writeFile(standaloneExt, 'export default () => {};\n');

  const plugins = createPiPlugins({
    agentDir,
    configDirName: CONFIG_DIR_NAME,
    selfExtensionPath: selfExt,
    selfPackageDir: selfPkg,
    DefaultPackageManager,
    SettingsManager,
  });

  return { root, agentDir, cwd, selfPkg, selfExt, thirdPkg, thirdExt, standaloneExt, plugins };
}

test('createPiPlugins installs, lists, toggles, and removes local packages and standalone paths while flushing settings before reload', async t => {
  const { agentDir, cwd, thirdPkg, thirdExt, standaloneExt, plugins } = await setup(t);
  const ctx = { cwd, isProjectTrusted: () => true };

  // Installing without explicit trust confirmation is rejected with 403.
  await assert.rejects(
    plugins.apply(ctx, { action: 'install', source: thirdPkg, scope: 'user' }, { canReload: true, reload: async () => {} }),
    { status: 403 },
  );

  // Install local plugin package and verify settings.json is flushed BEFORE reload() runs.
  let settingsAtReload = null;
  const installed = await plugins.apply(
    ctx,
    { action: 'install', source: thirdPkg, scope: 'user', confirmed: true },
    {
      canReload: true,
      reload: async () => {
        settingsAtReload = JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'));
      },
    },
  );
  assert.equal(installed.ok, true);
  assert.equal(installed.reloaded, true);
  assert.equal(installed.reloadRequired, false);
  assert.ok(Array.isArray(settingsAtReload?.packages) && settingsAtReload.packages.length === 1);

  // List shows installed package, discovered extension, and matched live extension commands.
  const listed = await plugins.list(ctx, {
    canReload: true,
    commands: [
      { name: 'hello', source: 'extension', description: 'Say hello', sourceInfo: { path: thirdExt, origin: 'package', source: thirdPkg } },
      { name: 'cli-only', source: 'extension', description: 'CLI ext', sourceInfo: { path: '/tmp/cli-ext.ts', origin: 'top-level' } },
    ],
  });
  assert.equal(listed.canReload, true);
  assert.equal(listed.pendingReload, false);
  const pkgItem = listed.packages.find(p => p.installedPath === thirdPkg);
  assert.ok(pkgItem);
  assert.equal(pkgItem.kind, 'local');
  assert.equal(pkgItem.canRemove, true);
  assert.equal(pkgItem.canUpdate, false);
  assert.equal(pkgItem.extensionCount, 1);
  assert.equal(pkgItem.enabledCount, 1);
  assert.deepEqual(pkgItem.commands, [{ name: 'hello', description: 'Say hello' }]);

  const extItem = listed.extensions.find(e => e.path === thirdExt);
  assert.ok(extItem);
  assert.equal(extItem.enabled, true);
  assert.equal(extItem.canToggle, true);
  assert.deepEqual(extItem.commands, [{ name: 'hello', description: 'Say hello' }]);

  // Runtime CLI (-e) extensions appear as read-only temporary extensions.
  const cliExt = listed.extensions.find(e => e.source === 'cli');
  assert.ok(cliExt);
  assert.equal(cliExt.scope, 'temporary');
  assert.equal(cliExt.canToggle, false);
  assert.deepEqual(cliExt.commands, [{ name: 'cli-only', description: 'CLI ext' }]);

  // Toggle package extension off without reload -> marks pendingReload and writes -<rel> to settings.json.
  const toggledOff = await plugins.apply(
    ctx,
    { action: 'toggle', path: thirdExt, scope: 'user', origin: 'package', source: pkgItem.source, enabled: false, reload: false },
    { canReload: true, reload: async () => { throw new Error('should not reload'); } },
  );
  assert.equal(toggledOff.reloaded, false);
  assert.equal(toggledOff.reloadRequired, true);
  assert.equal(plugins.isPendingReload(), true);

  const afterDisable = await plugins.list(ctx, { canReload: true, commands: [] });
  assert.equal(afterDisable.pendingReload, true);
  assert.equal(afterDisable.extensions.find(e => e.path === thirdExt)?.enabled, false);
  assert.equal(afterDisable.packages.find(p => p.installedPath === thirdPkg)?.enabledCount, 0);

  // Explicit reload clears pendingReload.
  let reloadCalls = 0;
  const reloaded = await plugins.apply(ctx, { action: 'reload' }, { canReload: true, reload: async () => { reloadCalls += 1; } });
  assert.equal(reloaded.reloaded, true);
  assert.equal(reloadCalls, 1);
  assert.equal(plugins.isPendingReload(), false);

  // Toggle package extension back on (passing absolute local path as source also resolves cleanly).
  await plugins.apply(
    ctx,
    { action: 'toggle', path: thirdExt, scope: 'user', origin: 'package', source: thirdPkg, enabled: true },
    { canReload: true, reload: async () => {} },
  );
  const afterEnable = await plugins.list(ctx, { canReload: true, commands: [] });
  assert.equal(afterEnable.extensions.find(e => e.path === thirdExt)?.enabled, true);

  // Add standalone extension file path, toggle it off, then remove-path (cleans up orphan toggle entries too).
  await assert.rejects(
    plugins.apply(ctx, { action: 'add-path', path: standaloneExt, scope: 'user' }, { canReload: true, reload: async () => {} }),
    { status: 403 },
  );
  await plugins.apply(ctx, { action: 'add-path', path: standaloneExt, scope: 'user', confirmed: true }, { canReload: true, reload: async () => {} });
  const withStandalone = await plugins.list(ctx, { canReload: true, commands: [] });
  assert.ok(withStandalone.extensionPaths.some(p => p.path === standaloneExt && p.canRemove));
  const standaloneItem = withStandalone.extensions.find(e => e.path === standaloneExt);
  assert.ok(standaloneItem && standaloneItem.enabled);

  await plugins.apply(
    ctx,
    { action: 'toggle', path: standaloneExt, scope: 'user', origin: 'top-level', enabled: false },
    { canReload: true, reload: async () => {} },
  );
  await plugins.apply(ctx, { action: 'remove-path', path: standaloneExt, scope: 'user' }, { canReload: true, reload: async () => {} });
  const settingsAfterRemovePath = JSON.parse(await readFile(join(agentDir, 'settings.json'), 'utf8'));
  assert.deepEqual(settingsAfterRemovePath.extensions ?? [], []);

  // Remove local package removes it from settings without deleting local files on disk.
  await plugins.apply(ctx, { action: 'remove', source: thirdPkg, scope: 'user' }, { canReload: true, reload: async () => {} });
  const finalListed = await plugins.list(ctx, { canReload: true, commands: [] });
  assert.equal(finalListed.packages.length, 0);
  await access(thirdExt);
});

test('createPiPlugins protects Deeppi itself from disable/uninstall and enforces project trust boundaries', async t => {
  const { cwd, selfPkg, selfExt, thirdPkg, plugins } = await setup(t);
  const untrustedCtx = { cwd, isProjectTrusted: () => false };

  // Install Deeppi itself as a user package, then verify self-protection.
  await plugins.apply(untrustedCtx, { action: 'install', source: selfPkg, scope: 'user', confirmed: true }, { canReload: false });
  const listed = await plugins.list(untrustedCtx, { canReload: false, commands: [] });
  const selfPkgItem = listed.packages.find(p => p.installedPath === selfPkg);
  const selfExtItem = listed.extensions.find(e => e.path === selfExt);
  assert.equal(selfPkgItem?.isSelf, true);
  assert.equal(selfPkgItem?.canRemove, false);
  assert.equal(selfExtItem?.isSelf, true);
  assert.equal(selfExtItem?.canToggle, false);
  assert.equal(listed.projectTrusted, false);

  await assert.rejects(
    plugins.apply(untrustedCtx, { action: 'remove', source: selfPkgItem.source, scope: 'user' }, { canReload: false }),
    { status: 409 },
  );
  await assert.rejects(
    plugins.apply(untrustedCtx, { action: 'toggle', path: selfExt, scope: 'user', origin: 'package', source: selfPkgItem.source, enabled: false }, { canReload: false }),
    { status: 409 },
  );

  // Untrusted project rejects project-scope mutations with 403 while still allowing user-scope mutations.
  await assert.rejects(
    plugins.apply(untrustedCtx, { action: 'install', source: thirdPkg, scope: 'project', confirmed: true }, { canReload: false }),
    { status: 403 },
  );
  await assert.rejects(
    plugins.apply(untrustedCtx, { action: 'add-path', path: selfExt, scope: 'project', confirmed: true }, { canReload: false }),
    { status: 403 },
  );

  // Reload without command context fails cleanly with 409.
  await assert.rejects(
    plugins.apply(untrustedCtx, { action: 'reload' }, { canReload: false }),
    { status: 409 },
  );
});
