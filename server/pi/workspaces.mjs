import { accessSync, constants, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { readPrivateJson, writePrivateJson } from '../private-json.mjs';
import { AppError, directory, plainObject } from '../settings.mjs';

const fileName = 'workspaces.json';
const maxWorkspaces = 128;
const maxRemoved = 256;
const maxSessionMarks = 4096;
const folderLimit = 200;
const scanLimit = 4096;
const compareNames = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;
const permissionDenied = error => error?.code === 'EACCES' || error?.code === 'EPERM';
const idPattern = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,254}[A-Za-z0-9])?$/u;
const labelOf = path => basename(path) || path;

export function normalizeCwd(value) {
  if (typeof value !== 'string' || !isAbsolute(value)) return '';
  const resolved = resolve(value);
  try { return realpathSync(resolved); } catch { return resolved; }
}

function expandPath(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
    throw new AppError(400, '目录路径格式无效。');
  }
  const trimmed = value.trim();
  const path = trimmed === '~' || trimmed.startsWith('~/') ? `${homedir()}${trimmed.slice(1)}` : trimmed;
  if (!isAbsolute(path)) throw new AppError(400, '请输入绝对路径或以 ~/ 开头的路径。');
  return resolve(path);
}

function reachableDirectory(value) {
  const path = expandPath(value);
  let canonical;
  try { canonical = directory(path); }
  catch (error) {
    try { accessSync(path, constants.F_OK); }
    catch (cause) {
      if (permissionDenied(cause)) throw new AppError(403, '没有访问该目录的权限。');
    }
    throw error;
  }
  try { accessSync(canonical, constants.R_OK | constants.X_OK); }
  catch (error) {
    if (permissionDenied(error)) throw new AppError(403, '没有访问该目录的权限。');
    throw new AppError(400, '目录不存在或无法访问。');
  }
  return canonical;
}

function cleanName(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > 120 || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new AppError(400, '工作区名称格式无效。');
  }
  return value.trim() || fallback;
}

function checkSessionId(id) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw new AppError(400, '会话 ID 无效。');
}

export function browseDirectory(value) {
  const path = reachableDirectory(value);
  const parent = dirname(path);
  const folders = [];
  let truncated = false;
  try {
    const entries = opendirSync(path);
    try {
      for (let scanned = 0; ; scanned++) {
        const entry = entries.readSync();
        if (!entry) break;
        if (scanned === scanLimit) { truncated = true; break; }
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (folders.length === folderLimit) { truncated = true; break; }
        folders.push({ path: join(path, entry.name), name: entry.name });
      }
    } finally { entries.closeSync(); }
  } catch (error) {
    if (permissionDenied(error)) throw new AppError(403, '没有读取该目录的权限。');
    throw new AppError(400, '无法读取该目录。');
  }
  folders.sort((a, b) => compareNames(a.name, b.name) || (a.name < b.name ? -1 : a.name === b.name ? 0 : 1));
  return { path, parent: parent === path ? null : parent, folders, truncated };
}

export function createPiWorkspaces({ agentDir }) {
  const dir = join(agentDir, 'deeppi');
  const file = join(dir, fileName);
  const workspaces = new Map();
  const removedWorkspaces = new Set();
  const archivedSessions = new Map();
  const unarchivedSessions = new Map();
  let error;

  function load() {
    const stored = readPrivateJson(file, 1024 * 1024);
    if (stored === undefined) return;
    if (stored?.version !== 1 || !Array.isArray(stored.workspaces) || !Array.isArray(stored.removedWorkspaces) ||
        !plainObject(stored.archivedSessions) || !plainObject(stored.unarchivedSessions)) {
      throw new Error('Invalid workspace store');
    }
    for (const item of stored.workspaces.slice(0, maxWorkspaces)) {
      if (!plainObject(item) || typeof item.cwd !== 'string' || !isAbsolute(item.cwd)) throw new Error('Invalid workspace entry');
      const cwd = normalizeCwd(item.cwd);
      if (!cwd) continue;
      workspaces.set(cwd, {
        cwd,
        name: cleanName(item.name, labelOf(cwd)),
        addedAt: Number.isFinite(item.addedAt) ? item.addedAt : 0,
      });
    }
    for (const item of stored.removedWorkspaces.slice(-maxRemoved)) {
      if (typeof item !== 'string' || !isAbsolute(item)) continue;
      const cwd = normalizeCwd(item);
      if (cwd && !workspaces.has(cwd)) removedWorkspaces.add(cwd);
    }
    for (const [id, entry] of Object.entries(stored.archivedSessions).slice(-maxSessionMarks)) {
      if (!idPattern.test(id) || !plainObject(entry)) continue;
      const reason = entry.reason === 'workspace-removed' ? 'workspace-removed' : entry.reason === 'manual' ? 'manual' : null;
      if (!reason) continue;
      archivedSessions.set(id, {
        reason,
        cwd: typeof entry.cwd === 'string' && isAbsolute(entry.cwd) ? normalizeCwd(entry.cwd) : '',
        archivedAt: Number.isFinite(entry.archivedAt) ? entry.archivedAt : 0,
      });
    }
    for (const [id, cwd] of Object.entries(stored.unarchivedSessions).slice(-maxSessionMarks)) {
      if (!idPattern.test(id) || typeof cwd !== 'string' || !isAbsolute(cwd)) continue;
      unarchivedSessions.set(id, normalizeCwd(cwd));
    }
  }

  try { load(); }
  catch { error = '工作区配置文件无法读取，请检查 Pi 数据目录中的私有文件；未覆盖现有内容。'; }

  function trimMaps() {
    while (removedWorkspaces.size > maxRemoved) removedWorkspaces.delete(removedWorkspaces.keys().next().value);
    while (archivedSessions.size > maxSessionMarks) archivedSessions.delete(archivedSessions.keys().next().value);
    while (unarchivedSessions.size > maxSessionMarks) unarchivedSessions.delete(unarchivedSessions.keys().next().value);
  }

  function persist() {
    if (error) throw new AppError(409, error);
    trimMaps();
    try {
      writePrivateJson(dir, fileName, {
        version: 1,
        workspaces: [...workspaces.values()],
        removedWorkspaces: [...removedWorkspaces],
        archivedSessions: Object.fromEntries(archivedSessions),
        unarchivedSessions: Object.fromEntries(unarchivedSessions),
      });
    } catch {
      throw new AppError(500, '无法保存工作区配置，请检查 Pi 数据目录与权限。');
    }
  }

  function findKey(path) {
    const expanded = expandPath(path);
    if (workspaces.has(expanded)) return expanded;
    const normalized = normalizeCwd(expanded);
    if (workspaces.has(normalized)) return normalized;
    return undefined;
  }

  function add(path, name, { overwriteName = true, sessionRecords = [] } = {}) {
    if (error) throw new AppError(409, error);
    const cwd = reachableDirectory(path);
    const existing = workspaces.get(cwd);
    if (!existing && workspaces.size >= maxWorkspaces) {
      throw new AppError(409, `最多可保存 ${maxWorkspaces} 个工作区。`);
    }
    const nextName = existing && !overwriteName
      ? existing.name
      : cleanName(name, existing?.name ?? labelOf(cwd));
    const wasRemoved = removedWorkspaces.has(cwd);
    const restoredIds = [];
    for (const [id, entry] of archivedSessions) {
      if (entry.reason === 'workspace-removed' && normalizeCwd(entry.cwd) === cwd) {
        restoredIds.push(id);
      }
    }
    if (wasRemoved) {
      for (const record of sessionRecords) {
        if (normalizeCwd(record.cwd) === cwd && !restoredIds.includes(record.id) &&
            !archivedSessions.has(record.id) && !unarchivedSessions.has(record.id)) {
          restoredIds.push(record.id);
        }
      }
    }
    const prevRemoved = wasRemoved;
    const prevArchived = new Map(restoredIds.filter(id => archivedSessions.has(id)).map(id => [id, archivedSessions.get(id)]));
    const prevUnarchived = [];
    for (const [id, markCwd] of unarchivedSessions) {
      if (markCwd === cwd) prevUnarchived.push([id, markCwd]);
    }
    const changed = !existing || existing.name !== nextName || wasRemoved || prevArchived.size > 0 || prevUnarchived.length > 0;
    if (!changed) return { cwd, name: nextName, added: false, restoredIds: [], restoredCount: 0 };

    workspaces.set(cwd, { cwd, name: nextName, addedAt: existing?.addedAt ?? Date.now() });
    removedWorkspaces.delete(cwd);
    for (const id of prevArchived.keys()) archivedSessions.delete(id);
    for (const [id] of prevUnarchived) unarchivedSessions.delete(id);
    try {
      persist();
    } catch (cause) {
      if (existing) workspaces.set(cwd, existing); else workspaces.delete(cwd);
      if (prevRemoved) removedWorkspaces.add(cwd);
      for (const [id, entry] of prevArchived) archivedSessions.set(id, entry);
      for (const [id, markCwd] of prevUnarchived) unarchivedSessions.set(id, markCwd);
      throw cause;
    }
    return { cwd, name: nextName, added: !existing, restoredIds, restoredCount: restoredIds.length };
  }

  function ensure(path) {
    if (error || typeof path !== 'string' || !path) return null;
    try { return add(path, undefined, { overwriteName: false }); }
    catch { return null; }
  }

  function rename(path, name) {
    if (error) throw new AppError(409, error);
    const key = findKey(path);
    if (!key) throw new AppError(404, '工作区不存在。');
    const existing = workspaces.get(key);
    const nextName = cleanName(name, labelOf(key));
    if (existing.name === nextName) return { cwd: key, name: nextName };
    workspaces.set(key, { ...existing, name: nextName });
    try { persist(); }
    catch (cause) { workspaces.set(key, existing); throw cause; }
    return { cwd: key, name: nextName };
  }

  function remove(path, sessionRecords = []) {
    if (error) throw new AppError(409, error);
    const key = findKey(path);
    if (!key) throw new AppError(404, '工作区不存在。');
    const existing = workspaces.get(key);
    const now = Date.now();
    const addedArchive = [];
    const removedUnarchive = [];
    for (const record of sessionRecords) {
      if (!record?.id || normalizeCwd(record.cwd) !== key) continue;
      if (unarchivedSessions.has(record.id)) removedUnarchive.push([record.id, unarchivedSessions.get(record.id)]);
      if (!archivedSessions.has(record.id)) {
        addedArchive.push([record.id, { reason: 'workspace-removed', cwd: key, archivedAt: now }]);
      }
    }
    workspaces.delete(key);
    removedWorkspaces.add(key);
    for (const [id] of removedUnarchive) unarchivedSessions.delete(id);
    for (const [id, entry] of addedArchive) archivedSessions.set(id, entry);
    try {
      persist();
    } catch (cause) {
      workspaces.set(key, existing);
      removedWorkspaces.delete(key);
      for (const [id] of addedArchive) archivedSessions.delete(id);
      for (const [id, markCwd] of removedUnarchive) unarchivedSessions.set(id, markCwd);
      throw cause;
    }
    return { cwd: key, archivedCount: addedArchive.length };
  }

  function archive(id, cwd) {
    if (error) throw new AppError(409, error);
    checkSessionId(id);
    const normalized = normalizeCwd(cwd);
    const prevArchived = archivedSessions.get(id);
    const prevUnarchived = unarchivedSessions.get(id);
    archivedSessions.set(id, { reason: 'manual', cwd: normalized, archivedAt: Date.now() });
    unarchivedSessions.delete(id);
    try { persist(); }
    catch (cause) {
      if (prevArchived) archivedSessions.set(id, prevArchived); else archivedSessions.delete(id);
      if (prevUnarchived !== undefined) unarchivedSessions.set(id, prevUnarchived);
      throw cause;
    }
  }

  function unarchive(id, cwd) {
    if (error) throw new AppError(409, error);
    checkSessionId(id);
    const normalized = normalizeCwd(cwd);
    const prevArchived = archivedSessions.get(id);
    const prevUnarchived = unarchivedSessions.get(id);
    archivedSessions.delete(id);
    if (normalized && !workspaces.has(normalized) && removedWorkspaces.has(normalized)) {
      unarchivedSessions.set(id, normalized);
    } else {
      unarchivedSessions.delete(id);
    }
    try { persist(); }
    catch (cause) {
      if (prevArchived) archivedSessions.set(id, prevArchived);
      if (prevUnarchived !== undefined) unarchivedSessions.set(id, prevUnarchived);
      else unarchivedSessions.delete(id);
      throw cause;
    }
  }

  function forgetSession(id) {
    if (error || (!archivedSessions.has(id) && !unarchivedSessions.has(id))) return;
    const prevArchived = archivedSessions.get(id);
    const prevUnarchived = unarchivedSessions.get(id);
    archivedSessions.delete(id);
    unarchivedSessions.delete(id);
    try { persist(); }
    catch {
      if (prevArchived) archivedSessions.set(id, prevArchived);
      if (prevUnarchived !== undefined) unarchivedSessions.set(id, prevUnarchived);
    }
  }

  function classify(id, cwd) {
    const normalized = normalizeCwd(cwd);
    const workspace = workspaces.get(normalized);
    const inWorkspace = Boolean(workspace);
    const entry = archivedSessions.get(id);
    if (entry) {
      return { inWorkspace, workspace, archived: true, archiveReason: entry.reason, ungrouped: !inWorkspace };
    }
    if (!inWorkspace && normalized && removedWorkspaces.has(normalized) && !unarchivedSessions.has(id)) {
      return { inWorkspace: false, workspace: undefined, archived: true, archiveReason: 'workspace-removed', ungrouped: true };
    }
    return { inWorkspace, workspace, archived: false, archiveReason: undefined, ungrouped: !inWorkspace };
  }

  return {
    list: () => ({ workspaces: [...workspaces.values()], ...(error ? { error } : {}) }),
    has: cwd => workspaces.has(normalizeCwd(cwd)),
    error: () => error,
    add,
    ensure,
    rename,
    remove,
    archive,
    unarchive,
    forgetSession,
    classify,
    browse: browseDirectory,
  };
}

const storeKey = Symbol.for('deeppi.workspaces.v1');
export function getPiWorkspaces({ agentDir }) {
  const stores = globalThis[storeKey] ??= new Map();
  if (!stores.has(agentDir)) stores.set(agentDir, createPiWorkspaces({ agentDir }));
  return stores.get(agentDir);
}
