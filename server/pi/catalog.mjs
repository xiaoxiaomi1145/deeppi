import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve as absolutePath, sep } from 'node:path';
import { getAgentDir, migrateSessionEntries, parseSessionEntries } from '@earendil-works/pi-coding-agent';
import { AppError } from '../settings.mjs';
import { normalizeCwd } from './workspaces.mjs';

const missing = () => new AppError(404, '未找到可读取的 Pi 会话。');
const isId = id => typeof id === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(id);
const cwdPath = cwd => typeof cwd === 'string' && isAbsolute(cwd) ? normalizeCwd(cwd) : '';
const order = (a, b) => a === b ? 0 : a < b ? -1 : 1;

function timestamp(value) {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(time) ? time : 0;
}

function title(name, firstMessage) {
  const brief = text => typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim().slice(0, 100) : '';
  return brief(name) || brief(firstMessage) || '新会话';
}

function userText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join(' ');
}

function liveInfo(ctx, branch) {
  const manager = ctx.sessionManager;
  let firstMessage = '';
  let firstCustom = '';
  let activity = 0;
  let messageCount = 0;
  for (const entry of branch) {
    if (entry.type === 'message' && entry.message) {
      const { message, timestamp: writtenAt } = entry;
      messageCount++;
      if (message.role === 'user') firstMessage ||= userText(message.content);
      if (message.role === 'user' || message.role === 'assistant') {
        activity = Math.max(activity, timestamp(message.timestamp) || timestamp(writtenAt));
      }
    } else if (entry.type === 'custom_message' && entry.display === true) {
      messageCount++;
      firstCustom ||= userText(entry.content);
      activity = Math.max(activity, timestamp(entry.timestamp));
    }
  }
  return {
    id: manager.getSessionId(), cwd: cwdPath(ctx.cwd || manager.getCwd()),
    title: title(manager.getSessionName(), firstMessage || firstCustom),
    updatedAt: activity || timestamp(manager.getHeader()?.timestamp), messageCount,
  };
}

function publicResolution({ id, path, cwd, title, updatedAt }) {
  return { id, path, cwd, title, updatedAt };
}

// listAll() reads direct subdirectories of the Pi agent's sessions directory.
function needsExplicitIndex(sessionDir) {
  if (!sessionDir) return false;
  const fromRoot = relative(join(getAgentDir(), 'sessions'), sessionDir);
  return !fromRoot || fromRoot === '..' || fromRoot.includes(sep) || isAbsolute(fromRoot);
}

function parseArchive(text, id) {
  const entries = parseSessionEntries(text);
  if (entries[0]?.type !== 'session' || entries[0].id !== id ||
      entries.some(entry => !entry || typeof entry.type !== 'string')) throw missing();
  migrateSessionEntries(entries);
  // Pi walks parent pointers without a cycle guard. Each native entry is appended
  // after its parent; validate that invariant before traversing an archived file.
  const seen = new Set();
  for (const entry of entries.slice(1)) {
    if (entry.type === 'session' || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id) ||
        (entry.parentId !== null && !seen.has(entry.parentId))) throw missing();
    seen.add(entry.id);
  }
  return entries;
}

function uniqueEntryId(seen) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const id = randomUUID().slice(0, 8);
    if (!seen.has(id)) return id;
  }
  return randomUUID();
}

export function createPiCatalog({ SessionManager, projectBranch, workspaces }) {
  async function readIndex(ctx, signal) {
    signal?.throwIfAborted();
    const sessionDir = ctx.sessionManager.getSessionDir();
    const indexes = [SessionManager.listAll(undefined, signal)];
    if (needsExplicitIndex(sessionDir)) indexes.push(SessionManager.listAll(sessionDir, undefined, signal));
    const sessions = (await Promise.all(indexes)).flat();
    signal?.throwIfAborted();
    const manager = ctx.sessionManager;
    const currentId = manager.getSessionId();
    const currentFile = manager.getSessionFile();
    const currentPath = currentFile ? absolutePath(currentFile) : undefined;
    const byId = new Map();
    for (const session of sessions) {
      if (!isId(session.id) || typeof session.path !== 'string' || !session.path) continue;
      const path = absolutePath(session.path);
      const current = path === currentPath && session.id === currentId;
      const candidate = {
        id: session.id, path, cwd: cwdPath(session.cwd) || (current ? cwdPath(ctx.cwd || manager.getCwd()) : ''),
        title: title(session.name, session.firstMessage === '(no messages)' ? '' : session.firstMessage),
        updatedAt: timestamp(session.modified) || timestamp(session.created), messageCount: session.messageCount,
      };
      const existing = byId.get(candidate.id);
      if (!existing || current || (existing.path !== currentPath && (
        candidate.updatedAt > existing.updatedAt ||
        (candidate.updatedAt === existing.updatedAt && order(candidate.path, existing.path) < 0)
      ))) byId.set(candidate.id, candidate);
    }
    return { byId, currentId, currentPath };
  }

  async function allRecords(ctx, signal) {
    const { byId } = await readIndex(ctx, signal);
    const current = liveInfo(ctx, ctx.sessionManager.getBranch());
    // Empty conversations are not saved until the first message triggers them.
    const rows = [
      ...(current.messageCount > 0 ? [current] : []),
      ...[...byId.values()].filter(row => row.id !== current.id && row.messageCount > 0),
    ].sort((a, b) => b.updatedAt - a.updatedAt || order(a.id, b.id));
    return { current, rows, byId };
  }

  async function list(ctx, signal) {
    const { current, rows } = await allRecords(ctx, signal);
    const currentId = current.id;
    const currentCwd = current.cwd;

    if (!workspaces) {
      const byCwd = new Map();
      if (currentCwd) byCwd.set(currentCwd, []);
      for (const { cwd, id, title: sessionTitle, updatedAt, messageCount } of rows) {
        if (!byCwd.has(cwd)) byCwd.set(cwd, []);
        byCwd.get(cwd).push({ id, cwd, title: sessionTitle, updatedAt, messageCount, archived: false, ungrouped: false, live: id === currentId });
      }
      const label = cwd => basename(cwd) || cwd || '未知工作区';
      const counts = new Map();
      for (const cwd of byCwd.keys()) counts.set(label(cwd), (counts.get(label(cwd)) ?? 0) + 1);
      const groups = [...byCwd].map(([cwd, sessions]) => ({
        cwd, name: counts.get(label(cwd)) > 1 && cwd ? cwd : label(cwd), saved: true, sessions,
      }));
      return { currentId, currentCwd, workspaces: groups, ungrouped: [], archived: [] };
    }

    const { workspaces: savedList, error } = workspaces.list();
    const groupMap = new Map(savedList.map(item => [item.cwd, {
      cwd: item.cwd,
      name: item.name,
      saved: true,
      sessions: [],
    }]));
    const ungrouped = [];
    const archived = [];

    for (const row of rows) {
      const state = workspaces.classify(row.id, row.cwd);
      const item = {
        id: row.id,
        cwd: row.cwd,
        title: row.title,
        updatedAt: row.updatedAt,
        messageCount: row.messageCount,
        archived: state.archived,
        ...(state.archiveReason ? { archiveReason: state.archiveReason } : {}),
        ungrouped: state.ungrouped,
        live: row.id === currentId,
      };
      if (state.archived) {
        archived.push(item);
      } else if (state.inWorkspace && groupMap.has(row.cwd)) {
        groupMap.get(row.cwd).sessions.push(item);
      } else {
        ungrouped.push(item);
      }
    }

    const orderedWorkspaces = [...groupMap.values()].sort((a, b) => {
      if (a.cwd === currentCwd && b.cwd !== currentCwd) return -1;
      if (b.cwd === currentCwd && a.cwd !== currentCwd) return 1;
      const aLatest = a.sessions[0]?.updatedAt ?? 0;
      const bLatest = b.sessions[0]?.updatedAt ?? 0;
      return bLatest - aLatest || a.name.localeCompare(b.name, 'zh-CN');
    });

    return {
      currentId,
      currentCwd,
      workspaces: orderedWorkspaces,
      ungrouped,
      archived,
      ...(error ? { error } : {}),
    };
  }

  async function findRecord(ctx, id, signal) {
    signal?.throwIfAborted();
    if (!isId(id)) throw missing();
    const { byId, currentId, currentPath } = await readIndex(ctx, signal);
    const found = byId.get(id);
    if (!found || (id === currentId && found.path !== currentPath)) throw missing();
    return found;
  }

  async function readArchive({ id, path }, signal) {
    try {
      // open() and Pi's internal file loader can migrate/repair the source JSONL.
      const text = await readFile(path, { encoding: 'utf8', signal });
      signal?.throwIfAborted();
      return parseArchive(text, id);
    } catch {
      signal?.throwIfAborted();
      throw missing();
    }
  }

  async function resolve(ctx, id, signal) {
    const found = await findRecord(ctx, id, signal);
    // Check the archive before handing the path to Pi's stateful switch operation.
    await readArchive(found, signal);
    return publicResolution(found);
  }

  async function history(ctx, id, signal) {
    signal?.throwIfAborted();
    if (!isId(id)) throw missing();
    if (id === ctx.sessionManager.getSessionId()) {
      const branch = ctx.sessionManager.getBranch();
      const { cwd, title: sessionTitle, updatedAt } = liveInfo(ctx, branch);
      return { id, title: sessionTitle, cwd, updatedAt, messages: projectBranch(branch) };
    }
    const found = await findRecord(ctx, id, signal);
    const { title: sessionTitle, cwd, updatedAt } = found;
    const entries = await readArchive(found, signal);
    try {
      const branch = SessionManager.inMemory(cwd || ctx.cwd, undefined, entries).getBranch();
      return { id, title: sessionTitle, cwd, updatedAt, messages: projectBranch(branch) };
    } catch {
      throw missing();
    }
  }

  async function renameSession(ctx, id, name, signal) {
    const found = await findRecord(ctx, id, signal);
    const raw = await readFile(found.path, { encoding: 'utf8', signal });
    signal?.throwIfAborted();
    const parsed = parseSessionEntries(raw);
    if (parsed[0]?.type !== 'session' || parsed[0].id !== id) throw missing();
    if ((parsed[0].version ?? 1) < 2) throw new AppError(409, '旧版会话文件请先在 Pi 中打开后再重命名。');
    const seen = new Set();
    let lastId = null;
    for (const entry of parsed.slice(1)) {
      if (entry.type === 'session' || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id) ||
          (entry.parentId !== null && !seen.has(entry.parentId))) throw missing();
      seen.add(entry.id);
      lastId = entry.id;
    }
    const clean = name.replace(/\s+/gu, ' ').trim();
    const record = {
      type: 'session_info',
      id: uniqueEntryId(seen),
      parentId: lastId,
      timestamp: new Date().toISOString(),
      name: clean,
    };
    const prefix = raw.length > 0 && !raw.endsWith('\n') ? '\n' : '';
    const handle = await open(found.path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw missing();
      await handle.writeFile(`${prefix}${JSON.stringify(record)}\n`, 'utf8');
    } finally {
      await handle.close();
    }
    return { id, title: clean };
  }

  async function deleteSession(ctx, id, signal) {
    const found = await findRecord(ctx, id, signal);
    const info = await lstat(found.path);
    if (!info.isFile()) throw missing();
    await unlink(found.path);
    return { id, cwd: found.cwd };
  }

  async function createSessionFile(ctx, targetCwd) {
    const customDir = ctx.sessionManager.usesDefaultSessionDir?.() === false ? ctx.sessionManager.getSessionDir() : undefined;
    const manager = SessionManager.create(targetCwd, customDir);
    const filePath = manager.getSessionFile();
    const header = manager.getHeader();
    if (!filePath || !header) throw new AppError(500, '无法在目标工作区创建会话文件。');
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(header)}\n`, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
    return { id: manager.getSessionId(), path: filePath, cwd: manager.getCwd() };
  }

  return { list, allRecords, resolve, history, renameSession, deleteSession, createSessionFile };
}
