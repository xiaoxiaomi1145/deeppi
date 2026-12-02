import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { browseDirectory, createPiWorkspaces } from '../server/pi/workspaces.mjs';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-workspaces-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  const dirA = join(root, 'alpha');
  const dirB = join(root, 'beta');
  await Promise.all([mkdir(dirA, { recursive: true }), mkdir(dirB, { recursive: true })]);
  return { root, agentDir, dirA, dirB };
}

test('workspaces persist privately, canonicalize symlinks, and ensure never overwrites custom names', async t => {
  const { root, agentDir, dirA, dirB } = await fixture(t);
  const linkA = join(root, 'alpha-link');
  await symlink(dirA, linkA);

  const store = createPiWorkspaces({ agentDir });
  const first = store.add(linkA, '我的项目');
  assert.equal(first.cwd, dirA);
  assert.equal(first.name, '我的项目');
  assert.equal(first.added, true);
  assert.equal(store.has(linkA), true);
  assert.equal(store.has(dirA), true);

  // ensure() preserves user-chosen custom name.
  const ensured = store.ensure(dirA);
  assert.equal(ensured.name, '我的项目');
  assert.equal(ensured.added, false);

  store.add(dirB);
  store.rename(dirB, 'Beta App');
  assert.deepEqual(store.list().workspaces.map(w => [w.cwd, w.name]), [[dirA, '我的项目'], [dirB, 'Beta App']]);

  const file = join(agentDir, 'deeppi', 'workspaces.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  const reopened = createPiWorkspaces({ agentDir });
  assert.deepEqual(reopened.list().workspaces.map(w => [w.cwd, w.name]), [[dirA, '我的项目'], [dirB, 'Beta App']]);
});

test('removing a workspace auto-archives its sessions into ungrouped, and re-adding restores and unarchives them while preserving manual archives', async t => {
  const { agentDir, dirA, dirB } = await fixture(t);
  const store = createPiWorkspaces({ agentDir });
  store.add(dirA, 'Alpha');
  store.add(dirB, 'Beta');

  const records = [
    { id: 'a-active', cwd: dirA },
    { id: 'a-manual', cwd: dirA },
    { id: 'b-active', cwd: dirB },
  ];
  store.archive('a-manual', dirA);
  assert.deepEqual(store.classify('a-manual', dirA), {
    inWorkspace: true, workspace: store.list().workspaces[0], archived: true, archiveReason: 'manual', ungrouped: false,
  });

  // Delete Alpha workspace -> a-active auto-archived to ungrouped; a-manual stays manually archived (now ungrouped).
  const removed = store.remove(dirA, records);
  assert.equal(removed.cwd, dirA);
  assert.equal(removed.archivedCount, 1);
  assert.equal(store.has(dirA), false);

  const aActiveAfterRemove = store.classify('a-active', dirA);
  assert.equal(aActiveAfterRemove.archived, true);
  assert.equal(aActiveAfterRemove.archiveReason, 'workspace-removed');
  assert.equal(aActiveAfterRemove.ungrouped, true);

  const aManualAfterRemove = store.classify('a-manual', dirA);
  assert.equal(aManualAfterRemove.archived, true);
  assert.equal(aManualAfterRemove.archiveReason, 'manual');
  assert.equal(aManualAfterRemove.ungrouped, true);

  // Even a session in dirA that was not in the snapshot when remove() ran is auto-archived into ungrouped.
  const aLate = store.classify('a-unseen', dirA);
  assert.equal(aLate.archived, true);
  assert.equal(aLate.archiveReason, 'workspace-removed');
  assert.equal(aLate.ungrouped, true);

  // Manually unarchiving a session while its workspace is still removed moves it to active ungrouped.
  store.unarchive('a-active', dirA);
  const aUnarchived = store.classify('a-active', dirA);
  assert.equal(aUnarchived.archived, false);
  assert.equal(aUnarchived.ungrouped, true);

  // Re-adding Alpha via reload verifies persistence + full restoration & unarchiving.
  const reloaded = createPiWorkspaces({ agentDir });
  const restored = reloaded.add(dirA, 'Alpha Restored', { sessionRecords: [...records, { id: 'a-unseen', cwd: dirA }] });
  assert.equal(restored.added, true);
  assert.equal(restored.restoredCount, 1); // a-unseen was still workspace-removed archived; a-active was manually unarchived.
  assert.equal(reloaded.classify('a-active', dirA).archived, false);
  assert.equal(reloaded.classify('a-active', dirA).ungrouped, false);
  assert.equal(reloaded.classify('a-unseen', dirA).archived, false);
  assert.equal(reloaded.classify('a-unseen', dirA).ungrouped, false);
  // Manual archive stays archived, now back under Alpha workspace (not ungrouped).
  const aManualAfterRestore = reloaded.classify('a-manual', dirA);
  assert.equal(aManualAfterRestore.archived, true);
  assert.equal(aManualAfterRestore.archiveReason, 'manual');
  assert.equal(aManualAfterRestore.ungrouped, false);
});

test('removing and immediately re-adding via ensure() restores all workspace-removed archived sessions', async t => {
  const { agentDir, dirA } = await fixture(t);
  const store = createPiWorkspaces({ agentDir });
  store.add(dirA);
  store.remove(dirA, [{ id: 's1', cwd: dirA }, { id: 's2', cwd: dirA }]);
  assert.equal(store.classify('s1', dirA).archived, true);
  assert.equal(store.classify('s2', dirA).archived, true);

  const ensured = store.ensure(dirA);
  assert.equal(ensured.added, true);
  assert.equal(ensured.restoredCount, 2);
  assert.equal(store.classify('s1', dirA).archived, false);
  assert.equal(store.classify('s1', dirA).ungrouped, false);
  assert.equal(store.classify('s2', dirA).archived, false);
  assert.equal(store.classify('s2', dirA).ungrouped, false);
});

test('corrupt workspace store fails closed without overwriting existing content', async t => {
  const { agentDir, dirA } = await fixture(t);
  const dir = join(agentDir, 'deeppi');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'workspaces.json');
  await writeFile(file, '{broken-json', { mode: 0o600 });

  const store = createPiWorkspaces({ agentDir });
  assert.ok(store.list().error);
  assert.throws(() => store.add(dirA), { status: 409 });
  assert.equal(await readFile(file, 'utf8'), '{broken-json');
});

test('browseDirectory returns visible subdirectories sorted naturally and rejects invalid paths', async t => {
  const { root } = await fixture(t);
  const parent = join(root, 'browse');
  await Promise.all([
    mkdir(join(parent, 'dir-10'), { recursive: true }),
    mkdir(join(parent, 'dir-2'), { recursive: true }),
    mkdir(join(parent, '.hidden'), { recursive: true }),
  ]);
  await writeFile(join(parent, 'plain.txt'), 'hi');

  const listing = browseDirectory(parent);
  assert.equal(listing.path, parent);
  assert.equal(listing.parent, root);
  assert.deepEqual(listing.folders.map(f => f.name), ['dir-2', 'dir-10']);
  assert.throws(() => browseDirectory('relative/path'), { status: 400 });
  assert.throws(() => browseDirectory(join(root, 'missing-dir')), { status: 400 });
});
