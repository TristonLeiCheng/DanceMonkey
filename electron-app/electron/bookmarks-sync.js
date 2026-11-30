const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const data = require('./bookmarks-sync-data');
const model = require('../src/bookmarks-model');
const { writeAtomic } = require('./bookmarks-store');
const { binding, REMOTE_PATH } = require('./bookmarks-github');

function createBookmarksSync({ directory, store, github, transport, onChanged = () => {}, debounceMs = 5000, pollMs = 180000 }) {
  const file = path.join(directory, 'state.json'), backupDirectory = path.join(directory, 'backups');
  let state = { version: 1, binding: null, base: null, auto: false, lastSyncedAt: null, pending: null };
  let error = '', fatal = '', busy = false, conflictCount = 0, plan = null, stopped = false, timer, poll, active;
  let controller = new AbortController();
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version !== 1 || typeof saved.auto !== 'boolean') throw Error('版本无效');
      if (saved.binding) binding(saved.binding);
      if (saved.base) data.validate(saved.base);
      if (saved.pending) {
        if (!saved.binding || typeof saved.pending.id !== 'string' || !Array.isArray(saved.pending.aliases)) throw Error('恢复记录无效');
        data.validate(saved.pending.local); data.validate(saved.pending.result);
        if (saved.pending.baseUsed) data.validate(saved.pending.baseUsed);
      }
      state = saved;
    }
  } catch { fatal = '书签同步状态无法读取，请检查 bookmarks-sync/state.json 或恢复该文件；本地书签未被修改'; }
  function save(next) { writeAtomic(file, next); state = next; }
  function recoverCompleted() {
    if (state.pending && store.load().syncTransactionId === state.pending.id) {
      save({ ...state, base: state.pending.result, pending: null, lastSyncedAt: new Date().toISOString() });
    }
  }
  function status() {
    let pendingCount = 0, libraryError = '';
    try { pendingCount = data.changes(state.base, data.project(store.load()).snapshot).length; }
    catch (cause) { libraryError = cause.message; }
    const auth = github.authStatus();
    const message = fatal || libraryError || error;
    return { binding: state.binding, remotePath: REMOTE_PATH, connected: !!auth.connected, login: auth.login || '', configured: !!auth.configured,
      auto: state.auto, initialized: !!state.base, busy, conflictCount, pendingCount, lastSyncedAt: state.lastSyncedAt,
      recoveryPending: !!state.pending, error: message,
      phase: busy ? 'syncing' : message ? 'error' : conflictCount ? 'conflict' : !state.binding ? 'local' : !auth.connected ? 'disconnected' : !state.base ? 'setup' : pendingCount || state.pending ? 'pending' : 'synced' };
  }
  function emit(libraryChanged = false) { try { onChanged({ libraryChanged }); } catch {} }
  function schedule() {
    clearTimeout(timer);
    if (stopped || !state.auto || !state.base || conflictCount || fatal) return;
    timer = setTimeout(() => { if (!busy && !stopped) sync().catch(() => {}); }, debounceMs); timer.unref?.();
  }
  function watch() {
    clearInterval(poll);
    if (!stopped && state.auto && state.base && !fatal) {
      poll = setInterval(() => { if (!busy && !conflictCount) sync().catch(() => {}); }, pollMs); poll.unref?.();
    }
  }
  let observedKey;
  try { observedKey = data.contentKey(data.project(store.load()).snapshot); } catch {}
  const unsubscribe = store.subscribe(() => {
    emit(true);
    try {
      const key = data.contentKey(data.project(store.load()).snapshot);
      if (key !== observedKey) { observedKey = key; schedule(); }
    } catch { /* The next status or manual sync reports invalid local data. */ }
  });
  function assertIdle() { if (fatal) throw Error(fatal); if (stopped) throw Error('应用正在退出，请稍后重试'); if (busy) throw Error('书签正在同步，请稍后重试'); }
  function run(operation) {
    assertIdle(); busy = true; error = ''; clearTimeout(timer); emit();
    active = (async () => {
      try { return await github.runWithAuth(auth => operation(auth, controller.signal)); }
      catch (cause) { error = cause.message || '书签同步失败，本地修改已保留'; throw Error(error); }
      finally { busy = false; active = null; emit(); }
    })();
    return active;
  }
  function requireBinding() { if (!state.binding) throw Error('请先选择书签同步仓库'); }
  async function configure(input) {
    const next = binding(input);
    return run(async (auth, signal) => {
      if (state.binding && JSON.stringify(next) === JSON.stringify(state.binding)) return status();
      if (state.binding) throw Error('请先断开当前书签仓库，再连接其他仓库');
      await transport.read(auth, next, signal);
      save({ ...state, binding: next, base: null, pending: null, auto: false, lastSyncedAt: null });
      plan = null; conflictCount = 0; watch(); return status();
    });
  }
  function unbind() {
    assertIdle(); save({ ...state, binding: null, base: null, pending: null, auto: false, lastSyncedAt: null });
    error = ''; conflictCount = 0; plan = null; clearTimeout(timer); watch(); emit(); return status();
  }
  function setAuto(enabled) {
    assertIdle();
    if (typeof enabled !== 'boolean') throw Error('自动同步设置无效');
    if (enabled && (!state.binding || !state.base || state.pending || conflictCount)) throw Error('请先手动完成一次同步并解决冲突');
    save({ ...state, auto: enabled }); watch(); if (enabled) schedule(); else clearTimeout(timer);
    emit(); return status();
  }
  async function build(auth, signal) {
    requireBinding(); recoverCompleted();
    const remote = await transport.read(auth, state.binding, signal);
    if (!remote.sha && state.base) throw Error('远端书签文件已被删除，已暂停同步；请恢复远端文件，或断开后重新连接');
    let base = state.base;
    const pending = state.pending;
    const projected = data.prepare(store.load(), remote.snapshot, base);
    if (pending) {
      const oldAliases = new Map(pending.aliases);
      projected.snapshot = data.remap(projected.snapshot, oldAliases);
      for (const [old, current] of projected.aliases) projected.aliases.set(old, oldAliases.get(current) || current);
      for (const [old, current] of oldAliases) projected.aliases.set(old, current);
      base = pending.confirmed || data.contentKey(remote.snapshot) === data.contentKey(pending.result) ? pending.local : pending.baseUsed;
    }
    const merged = data.merge(base, projected.snapshot, remote.snapshot);
    const result = { id: randomUUID(), base, local: projected.snapshot, aliases: projected.aliases, remote, copies: {}, merged };
    plan = result; conflictCount = merged.conflicts.length;
    return result;
  }
  function publicPlan(value) {
    return { id: value.id, firstSync: !state.base, conflicts: value.merged.conflicts, notes: value.merged.notes,
      names: Object.fromEntries(['tabs', 'categories', 'types'].flatMap(key => [...value.remote.snapshot[key], ...value.local[key]].map(row => [row.id, row.name]))),
      upload: data.changes(value.remote.snapshot, value.merged.snapshot), download: data.changes(value.local, value.merged.snapshot) };
  }
  function preview() { return run(async (auth, signal) => publicPlan(await build(auth, signal))); }
  function backup(library) {
    fs.mkdirSync(backupDirectory, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`;
    writeAtomic(path.join(backupDirectory, name), library);
    // Keep the most recent 30 local pre-sync snapshots.
    const names = fs.readdirSync(backupDirectory).filter(name => /^\d{4}-.*\.json$/.test(name)).sort();
    for (const old of names.slice(0, -30)) fs.unlinkSync(path.join(backupDirectory, old));
  }
  async function commit(auth, signal, value, choices) {
    const currentProjection = data.project(store.load());
    const current = data.remap(currentProjection.snapshot, value.aliases);
    if (data.contentKey(current) !== data.contentKey(value.local)) throw Error('本地书签已更新，请重新预览后同步');
    const merged = data.merge(value.base, value.local, value.remote.snapshot, choices, value.copies);
    if (merged.conflicts.some(conflict => !conflict.resolved)) throw Error('请为每项冲突选择处理方式');
    const check = await transport.read(auth, state.binding, signal);
    if (check.sha !== value.remote.sha) { plan = null; throw Error('远端书签已更新，请重新预览后同步'); }
    const pending = { id: randomUUID(), baseUsed: value.base, local: value.local, result: merged.snapshot, aliases: [...value.aliases], previousSha: check.sha, confirmed: false };
    save({ ...state, pending });
    const changed = data.contentKey(merged.snapshot) !== data.contentKey(check.snapshot);
    if (changed) await transport.write(auth, state.binding, merged.snapshot, check.sha, signal);
    pending.confirmed = true;
    save({ ...state, pending });
    // Local edits can continue while GitHub responds. Rebase them onto what was
    // actually uploaded; never replace the live store with a stale preview.
    const latest = store.load();
    const latestSnapshot = data.remap(data.project(latest).snapshot, value.aliases);
    const rebased = data.merge(value.local, latestSnapshot, merged.snapshot);
    if (rebased.conflicts.length) {
      plan = null; conflictCount = rebased.conflicts.length;
      throw Error('上传期间本地书签有新的冲突，修改已保留，请重新预览处理');
    }
    const needsInstall = data.contentKey(latestSnapshot) !== data.contentKey(rebased.snapshot) || [...value.aliases].some(([old, id]) => old !== id && data.COLLECTIONS.some(key => latest[key].some(row => row.id === old)));
    if (needsInstall) {
      backup(latest);
      store.replace(data.materialize(rebased.snapshot, latest, value.aliases, pending.id), latest.revision);
    }
    save({ ...state, base: merged.snapshot, pending: null, lastSyncedAt: new Date().toISOString() });
    plan = null; conflictCount = 0; error = ''; watch(); emit(needsInstall);
    if (data.contentKey(rebased.snapshot) !== data.contentKey(merged.snapshot)) schedule();
    else clearTimeout(timer);
    return { ...status(), busy: false, phase: data.contentKey(rebased.snapshot) !== data.contentKey(merged.snapshot) ? 'pending' : 'synced' };
  }
  function apply(input) {
    return run(async (auth, signal) => {
      if (!plan || plan.id !== input?.id) throw Error('同步预览已过期，请重新预览');
      return commit(auth, signal, plan, input.choices || {});
    });
  }
  function sync() {
    return run(async (auth, signal) => {
      if (!state.base) throw Error('首次同步请先预览并确认合并结果');
      const value = await build(auth, signal);
      if (value.merged.conflicts.length) { emit(); return { ...status(), busy: false, phase: 'conflict' }; }
      return commit(auth, signal, value, {});
    });
  }
  function backups() {
    if (!fs.existsSync(backupDirectory)) return [];
    return fs.readdirSync(backupDirectory).filter(name => /^\d{4}-[\dTZ-]+-[a-f\d-]+\.json$/.test(name)).sort().reverse().slice(0, 30).map(name => ({ id: name, createdAt: fs.statSync(path.join(backupDirectory, name)).mtime.toISOString() }));
  }
  function restore(id) {
    assertIdle();
    if (!backups().some(item => item.id === id)) throw Error('备份不存在，请重新选择');
    const saved = model.validate(JSON.parse(fs.readFileSync(path.join(backupDirectory, id), 'utf8')));
    const current = store.load();
    backup(current);
    // Stop automation before restoring. Keep the baseline so restored edits and
    // tombstones are reviewed against the current remote on the next sync.
    save({ ...state, auto: false, pending: null }); clearTimeout(timer); watch();
    const projected = data.project(saved), currentProjected = data.project(current).snapshot;
    for (const collection of data.COLLECTIONS) for (const row of currentProjected[collection]) {
      if (!projected.snapshot[collection].some(item => item.id === row.id)) projected.snapshot[collection].push({ ...row, deletedAt: new Date().toISOString() });
    }
    // Merge repairs references to removed parents and protected base types.
    const repaired = data.merge(null, projected.snapshot, projected.snapshot).snapshot;
    store.replace(data.materialize(repaired, { ...saved, revision: current.revision }, projected.aliases, null), current.revision);
    plan = null; error = ''; conflictCount = 0; emit(true); return status();
  }
  watch();
  return { status, configure, unbind, setAuto, preview, apply, sync, backups, restore, backupDirectory,
    async shutdown() { stopped = true; clearTimeout(timer); clearInterval(poll); controller.abort(); await active?.catch(() => {}); },
    resume() { stopped = false; controller = new AbortController(); watch(); schedule(); },
    dispose() { unsubscribe(); return this.shutdown(); },
  };
}
module.exports = { createBookmarksSync };
