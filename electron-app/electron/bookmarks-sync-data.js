const { randomUUID } = require('node:crypto');
const model = require('../src/bookmarks-model');
const COLLECTIONS = ['tabs', 'categories', 'types', 'bookmarks'];
const COMMON = ['id', 'name', 'order', 'createdAt', 'updatedAt', 'deletedAt'];
const FIELDS = {
  tabs: COMMON,
  categories: [...COMMON, 'tabId'],
  types: [...COMMON, 'kind', 'icon', 'color', 'builtin'],
  bookmarks: [...COMMON, 'path', 'typeId', 'tabId', 'categoryId', 'description', 'aliases', 'tags', 'pinned', 'archivedAt'],
};
const copy = value => JSON.parse(JSON.stringify(value));
const empty = () => ({ format: 'dance-monkey.bookmarks', version: 1, tabs: [], categories: [], types: [], bookmarks: [] });
const index = rows => new Map(rows.map(row => [row.id, row]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const semantic = (collection, row) => row == null ? null : Object.fromEntries(FIELDS[collection].filter(key => !['createdAt', 'updatedAt'].includes(key)).map(key => [key, row[key]]));
const equal = (collection, a, b) => same(semantic(collection, a), semantic(collection, b));
function contentKey(snapshot) {
  return JSON.stringify(COLLECTIONS.map(key => [...snapshot[key]].sort((a, b) => a.id.localeCompare(b.id)).map(row => semantic(key, row))));
}
function validate(snapshot) {
  if (snapshot?.format !== 'dance-monkey.bookmarks' || snapshot.version !== 1 || Object.keys(snapshot).some(key => !['format', 'version', ...COLLECTIONS].includes(key))) throw Error('远端书签格式不兼容，请更新应用或恢复备份');
  for (const key of COLLECTIONS) {
    if (!Array.isArray(snapshot[key]) || snapshot[key].length > 10000) throw Error('远端书签数量或格式无效');
    for (const row of snapshot[key]) {
      if (!row || Object.keys(row).some(field => !FIELDS[key].includes(field)) || FIELDS[key].some(field => !(field in row))) throw Error('远端书签包含不支持的字段，已停止同步');
      if (!/^[a-zA-Z0-9:_-]{1,100}$/.test(row.id) || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 2000 || !Number.isFinite(row.order) || row.order < 0) throw Error('远端书签记录无效');
      for (const field of ['createdAt', 'updatedAt', 'deletedAt', ...(key === 'bookmarks' ? ['archivedAt'] : [])]) {
        if (row[field] === null && ['deletedAt', 'archivedAt'].includes(field)) continue;
        if (typeof row[field] !== 'string' || row[field].length > 40 || !Number.isFinite(Date.parse(row[field]))) throw Error('远端书签时间字段无效');
      }
      if (key === 'types' && (!Object.hasOwn(model.kinds, row.kind) || typeof row.builtin !== 'boolean' || !/^#[a-f0-9]{6}$/i.test(row.color) || typeof row.icon !== 'string' || row.icon.length > 8)) throw Error('远端书签类型无效');
      if (key === 'bookmarks') {
        if (typeof row.description !== 'string' || row.description.length > 50000 || typeof row.path !== 'string' || row.path.length > 10000 || typeof row.pinned !== 'boolean') throw Error('远端书签内容无效');
        for (const field of ['aliases', 'tags']) if (!Array.isArray(row[field]) || row[field].length > 1000 || row[field].some(value => typeof value !== 'string' || value.length > 2000)) throw Error('远端书签标签无效');
      }
    }
  }
  for (const kind of Object.keys(model.kinds)) {
    const found = snapshot.types.filter(type => type.builtin && type.kind === kind);
    if (found.length !== 1 || found[0].id !== `builtin-${kind}` || found[0].deletedAt) throw Error('远端基础书签类型缺失或重复');
  }
  model.validate({ ...snapshot, version: 1, revision: 1 });
  const types = index(snapshot.types);
  for (const row of snapshot.bookmarks) {
    if (types.get(row.typeId).kind === 'web') {
      let url;
      try { url = new URL(row.path); } catch { throw Error('远端网页书签地址无效'); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('远端网页地址不安全，已停止同步');
    } else if (row.path !== '') throw Error('远端书签包含本机路径，已停止同步');
  }
  return snapshot;
}
function remap(snapshot, ids) {
  const result = copy(snapshot);
  for (const key of COLLECTIONS) for (const row of result[key]) {
    for (const field of ['id', 'tabId', 'categoryId', 'typeId']) if (row[field]) row[field] = ids.get(row[field]) || row[field];
  }
  return result;
}
// Explicit allowlist: paths, usage counters, credentials and arbitrary legacy
// fields never enter the shared document. File targets are bound on each device.
function project(library) {
  model.validate(library);
  const snapshot = empty(), aliases = new Map();
  const types = index(library.types);
  for (const key of COLLECTIONS) snapshot[key] = library[key].map(row => {
    const defaults = { deletedAt: null, archivedAt: null, tabId: null, categoryId: null, description: '', aliases: [], tags: [], pinned: false, builtin: false };
    const clean = Object.fromEntries(FIELDS[key].map(field => [field, row[field] ?? defaults[field]]));
    if (key === 'bookmarks') {
      clean.aliases = [...new Set(clean.aliases)].sort(); clean.tags = [...new Set(clean.tags)].sort();
      if (types.get(row.typeId).kind !== 'web') clean.path = '';
    }
    if (key === 'types' && row.builtin) aliases.set(row.id, `builtin-${row.kind}`);
    return clean;
  });
  return { snapshot: validate(remap(snapshot, aliases)), aliases };
}
// Independently migrated installations have different UUIDs. Match unambiguous
// identities only on first connection; subsequent operations always use IDs.
function alignFirst(local, remote) {
  let snapshot = copy(local);
  const aliases = new Map();
  const identity = (key, row) => key === 'tabs' ? row.name : key === 'types' ? `${row.kind}\0${row.name}` : key === 'categories' ? `${row.tabId}\0${row.name}` : row.path ? `${row.typeId}\0${row.tabId}\0${row.categoryId}\0${row.name}\0${row.path}` : null;
  for (const key of ['types', 'tabs', 'categories', 'bookmarks']) {
    const remoteIds = new Set(remote[key].map(row => row.id));
    for (const row of snapshot[key]) {
      if (remoteIds.has(row.id) || row.builtin) continue;
      const signature = identity(key, row);
      if (!signature || snapshot[key].filter(other => identity(key, other) === signature).length !== 1) continue;
      const matches = remote[key].filter(other => identity(key, other) === signature);
      if (matches.length === 1 && !snapshot[key].some(other => other.id === matches[0].id)) aliases.set(row.id, matches[0].id);
    }
    snapshot = remap(snapshot, aliases);
  }
  return { snapshot, aliases };
}
function prepare(library, remote, base) {
  const projected = project(library);
  if (base) return projected;
  const aligned = alignFirst(projected.snapshot, remote);
  for (const [old, current] of projected.aliases) projected.aliases.set(old, aligned.aliases.get(current) || current);
  for (const [old, current] of aligned.aliases) projected.aliases.set(old, current);
  return { snapshot: aligned.snapshot, aliases: projected.aliases };
}
function repair(snapshot, sources) {
  const notes = [];
  const tabs = index(snapshot.tabs.filter(row => !row.deletedAt));
  for (const category of snapshot.categories) if (!category.deletedAt && !tabs.has(category.tabId)) {
    category.deletedAt = snapshot.tabs.find(tab => tab.id === category.tabId)?.deletedAt || category.updatedAt;
  }
  const categories = index(snapshot.categories.filter(row => !row.deletedAt));
  const types = index(snapshot.types);
  for (const row of snapshot.bookmarks) {
    if (row.tabId && !tabs.has(row.tabId)) { row.tabId = null; row.categoryId = null; if (!row.deletedAt) notes.push(`「${row.name}」所属选项卡已删除，已移入收件箱`); }
    if (row.categoryId && !categories.has(row.categoryId)) { row.categoryId = null; if (!row.deletedAt) notes.push(`「${row.name}」所属分类已删除，已移入未分类`); }
    if (row.categoryId) row.tabId = categories.get(row.categoryId).tabId;
    const type = types.get(row.typeId);
    if (!type) throw Error('合并后的书签类型缺失，请检查远端数据');
    if (type.deletedAt) row.typeId = `builtin-${type.kind}`;
    // A type can change kind while unused on one device, while another device
    // creates a bookmark using its old kind. Preserve the bookmark's target.
    const origin = sources.find(source => source.bookmarks.some(item => item.id === row.id && item.typeId === row.typeId && item.path === row.path));
    const originalKind = origin?.types.find(item => item.id === row.typeId)?.kind;
    if (originalKind && originalKind !== type.kind) {
      row.typeId = `builtin-${originalKind}`;
      notes.push(`「${row.name}」的类型打开方式已变化，已保留原打开方式`);
    }
  }
  // Same-name independent creations remain distinct, with a visible disambiguation.
  for (const key of ['tabs', 'categories', 'types']) {
    const seen = new Set();
    for (const row of [...snapshot[key]].filter(row => !row.deletedAt).sort((a, b) => a.id.localeCompare(b.id))) {
      const scope = key === 'categories' ? row.tabId : '';
      let name = row.name, suffix = 2;
      while (seen.has(`${scope}\0${name}`)) name = `${row.name} (${suffix++})`;
      if (name !== row.name) { notes.push(`同名${key === 'tabs' ? '选项卡' : key === 'categories' ? '分类' : '类型'}「${row.name}」已区分名称`); row.name = name; }
      seen.add(`${scope}\0${name}`);
    }
  }
  return notes;
}
function merge(base, local, remote, choices = {}, copies = {}) {
  const result = empty(), conflicts = [];
  const missing = row => row ? { ...copy(row), deletedAt: row.updatedAt } : null;
  for (const collection of COLLECTIONS) {
    const b = index(base?.[collection] || []), l = index(local[collection]), r = index(remote[collection]);
    for (const id of new Set([...b.keys(), ...l.keys(), ...r.keys()])) {
      const before = b.get(id) || null, left = l.get(id) || missing(before), right = r.get(id) || missing(before);
      if (!left && !right) continue;
      if (!left || !right) { result[collection].push(copy(left || right)); continue; }
      if (equal(collection, left, right)) { result[collection].push(copy(left)); continue; }
      if (before && equal(collection, before, left)) { result[collection].push(copy(right)); continue; }
      if (before && equal(collection, before, right)) { result[collection].push(copy(left)); continue; }
      let candidate = copy(left), fields = [];
      const deletionConflict = Boolean(left.deletedAt) !== Boolean(right.deletedAt);
      if (deletionConflict) fields = ['record'];
      else {
        const grouped = collection === 'bookmarks' ? [['tabId', 'categoryId'], ['typeId', 'path'], ['deletedAt', 'archivedAt']] : [];
        const used = new Set(grouped.flat());
        const groups = [...grouped, ...FIELDS[collection].filter(key => !['id', 'createdAt', 'updatedAt'].includes(key) && !used.has(key)).map(key => [key])];
        for (const group of groups) {
          const pick = row => row && group.map(field => row[field]);
          if (same(pick(left), pick(right))) continue;
          if (before && same(pick(before), pick(left))) for (const field of group) candidate[field] = copy(right[field]);
          else if (!before || !same(pick(before), pick(right))) fields.push(...group);
        }
      }
      if (fields.length) {
        const key = `${collection}:${id}`, strategy = choices[key];
        if (strategy && !['local', 'remote', ...(collection === 'bookmarks' ? ['both'] : [])].includes(strategy)) throw Error('请选择有效的冲突处理方式');
        conflicts.push({ key, collection, id, name: left.name || right.name, fields, local: copy(left), remote: copy(right), resolved: Boolean(strategy), options: collection === 'bookmarks' ? ['local', 'remote', 'both'] : ['local', 'remote'] });
        if (strategy === 'remote') {
          if (fields.includes('record')) candidate = copy(right);
          else for (const field of fields) candidate[field] = copy(right[field]);
        }
        if (strategy === 'both') {
          candidate = copy(left);
          const duplicate = { ...copy(right), id: copies[key] ||= randomUUID(), name: `${right.name}（另一版本）` };
          result.bookmarks.push(duplicate);
        }
      }
      candidate.createdAt = [left.createdAt, right.createdAt].sort()[0];
      candidate.updatedAt = [left.updatedAt, right.updatedAt].sort().at(-1);
      result[collection].push(candidate);
    }
  }
  const notes = repair(result, [local, remote]);
  validate(result);
  return { snapshot: result, conflicts, notes };
}
function changes(before, after) {
  const result = [];
  for (const collection of COLLECTIONS) {
    const prior = index(before?.[collection] || []);
    for (const row of after[collection]) if (!equal(collection, prior.get(row.id), row)) result.push({ collection, id: row.id, name: row.name, deleted: !!row.deletedAt, added: !prior.has(row.id) });
  }
  return result;
}
function materialize(snapshot, current, aliases = new Map(), transactionId) {
  validate(snapshot);
  const next = { ...copy(current), revision: current.revision + 1, updatedAt: new Date().toISOString(), syncTransactionId: transactionId };
  const types = index(current.types);
  for (const collection of COLLECTIONS) {
    const old = new Map(current[collection].map(row => [aliases.get(row.id) || row.id, row]));
    next[collection] = snapshot[collection].map(row => {
      const prior = old.get(row.id);
      const item = { ...prior, ...copy(row), revision: (prior?.revision || 0) + 1 };
      if (collection === 'bookmarks') {
        // Device-local credential handles survive the first synchronization's
        // UUID alignment. They are absent from the explicit shared allowlist.
        if (prior) item.credentialId = prior.credentialId || prior.id;
        const kind = snapshot.types.find(type => type.id === row.typeId).kind;
        if (kind !== 'web') item.path = prior && types.get(prior.typeId)?.kind === kind ? prior.path : '';
        item.clickCount = prior?.clickCount || 0; item.lastClicked = prior?.lastClicked || null;
      }
      return item;
    });
  }
  return model.validate(next);
}
module.exports = { COLLECTIONS, FIELDS, empty, validate, project, prepare, remap, merge, changes, materialize, contentKey };
