const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const defaultGit = require("isomorphic-git");
const { createPkbPolicy, assertRemoteGovernorsAllowed } = require("./pkb-policy");
const { assertTaskReferences, planTaskMerge, finishTaskMerge, describeTaskSide } = require("./task-sync-data");

// SVG is included for whiteboards in HTML notes; notes only ever show it through <img>.
const EXTENSIONS = new Set([".md", ".html", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
// Only the two Zen Task stores participate; arbitrary JSON may contain secrets
// or device-specific configuration and must remain outside the sync scope.
const TASK_FILE = "Journal/task-module.json";
const PROJECT_FILE = "Journal/zentask-projects.json";
const TASK_DATA_FILES = new Set([TASK_FILE, PROJECT_FILE]);
const LIMITS = { fileBytes: 10 * 1024 * 1024, totalBytes: 200 * 1024 * 1024, files: 5000 };
const oidOf = (data) => crypto.createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
const inside = (parent, child) => child === parent || child.startsWith(`${parent}${path.sep}`);

function allowed(file) {
  if ([...TASK_DATA_FILES].some((name) => name.toLowerCase() === file.toLowerCase()) && !TASK_DATA_FILES.has(file)) {
    throw new Error(`任务/项目数据路径大小写不兼容，请使用标准路径：${file}`);
  }
  return !file.split("/").some((part) => part.startsWith(".")) &&
    (EXTENSIONS.has(path.posix.extname(file).toLowerCase()) || TASK_DATA_FILES.has(file));
}

// Only HTML notes created by DM sync. Saved or exported web pages in the vault
// stay local, whatever their size, so the marker is checked before size limits.
const DM_HTML_MARKER = /<meta\s+name=["']dm-note["']/i;
const isHtml = (file) => path.posix.extname(file).toLowerCase() === ".html";
function managedHtml(head) { return DM_HTML_MARKER.test(Buffer.from(head).subarray(0, 4096).toString("utf8")); }
function readHead(target) {
  const buffer = Buffer.alloc(4096);
  const fd = fs.openSync(target, "r");
  try { return buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)); } finally { fs.closeSync(fd); }
}

function validateTaskData(file, content, source) {
  if (!TASK_DATA_FILES.has(file)) return;
  try {
    const parsed = JSON.parse(content.toString("utf8"));
    // Match the legacy array and upper/lower-case envelopes accepted by Zen
    // Task, without normalizing or dropping fields from the transmitted bytes.
    const items = Array.isArray(parsed) ? parsed : parsed?.Items || parsed?.items;
    if (!Array.isArray(items) || items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
      throw new Error("invalid-items");
    }
    return items;
  } catch {
    throw new Error(`${source}任务/项目数据格式无效：${file}。需要 JSON 数组或包含 Items/items 数组的对象，未修改本地数据。`);
  }
}

function validatePath(file) {
  const parts = file.split("/");
  if (!file || file.normalize("NFC") !== file || parts.some((part) => !part || part === "." || part === ".." ||
      /[<>:"\\|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`笔记路径无法安全跨平台同步：${file}`);
  }
}

function validatePaths(files) {
  const names = new Map();
  for (const file of files) {
    validatePath(file);
    const parts = file.split("/");
    for (let i = 1; i <= parts.length; i += 1) {
      const name = parts.slice(0, i).join("/");
      const key = name.toLowerCase();
      if (names.has(key) && names.get(key) !== name) throw new Error(`存在大小写冲突路径：${name}`);
      names.set(key, name);
    }
  }
  const set = new Set(files);
  for (const file of files) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      if (set.has(parts.slice(0, i).join("/"))) throw new Error(`文件与目录发生冲突：${file}`);
    }
  }
}

function planChanges(base, local, remote) {
  const uploads = [], downloads = [], deletions = [], conflicts = [];
  for (const file of [...new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])].sort()) {
    const b = Object.hasOwn(base, file) ? base[file] : null;
    const l = Object.hasOwn(local, file) ? local[file] : null;
    const r = Object.hasOwn(remote, file) ? remote[file] : null;
    if (l === r) continue;
    if (l === b) {
      if (r) downloads.push(file); else deletions.push({ path: file, side: "local" });
    } else if (r === b) {
      if (l) uploads.push(file); else deletions.push({ path: file, side: "remote" });
    } else conflicts.push(file);
  }
  return { uploads, downloads, deletions, conflicts };
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function createGitHubSync({ root, directory, git = defaultGit, http, getToken, withLocalCommit = operation => operation() }) {
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(directory, { recursive: true });
  root = fs.realpathSync(root);
  directory = fs.realpathSync(directory);
  const stateFile = path.join(directory, "state.json");
  const pendingFile = path.join(directory, "pending.json");
  const gitdir = path.join(directory, "objects.git");
  const options = { fs, dir: directory, gitdir };
  let state = { version: 1, root, binding: null, base: {}, lastSync: null };
  let error = "";
  let busy = false;
  let prepared = null;
  if (inside(root, directory) || inside(directory, root)) error = "笔记库与同步数据目录不能相互包含。";
  try {
    if (fs.existsSync(stateFile)) {
      const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (saved.version !== 1 || saved.root !== root || !saved.base || typeof saved.base !== "object") {
        throw new Error("invalid-state");
      }
      state = saved;
    }
  } catch { error = "同步状态损坏或笔记目录已变化，请先备份并检查同步数据目录，不会覆盖笔记。"; }

  function status() {
    return { binding: state.binding && { ...state.binding }, lastSync: state.lastSync, busy, error,
      pending: fs.existsSync(pendingFile), backupDirectory: path.join(directory, "backups"),
      conflictDirectory: path.join(directory, "conflicts"), limits: LIMITS, extensions: [...EXTENSIONS] };
  }

  async function exclusive(operation) {
    if (busy) throw new Error("已有 Git 同步操作正在进行。");
    if (error) throw new Error(error);
    busy = true;
    try { return await operation(); } finally { busy = false; }
  }

  function safeTarget(file) {
    validatePath(file);
    let current = root;
    if (fs.realpathSync(root) !== root) throw new Error("笔记库目录发生变化，已停止同步。");
    const parts = file.split("/");
    for (let index = 0; index < parts.length; index += 1) {
      current = path.join(current, parts[index]);
      try {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory()) ||
            (index === parts.length - 1 && !stat.isFile())) throw new Error(`不安全的笔记路径：${file}`);
      } catch (cause) { if (cause.code !== "ENOENT") throw cause; }
    }
    return current;
  }

  function scanLocal() {
    // Fresh policy instance per scan: caches never outlive one preview()/sync()
    // pass, so a manifest edited between calls is always re-checked.
    createPkbPolicy().assertLocalRootAllowed(root, { label: "笔记库" });
    const files = Object.create(null), data = Object.create(null);
    let bytes = 0, visited = 0;
    function walk(folder, prefix = "", depth = 0) {
      if (depth > 60) throw new Error("本地笔记目录层级过深。");
      for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
        if (++visited > 20000) throw new Error("笔记目录条目过多，请使用专用笔记库。");
        if (item.name.startsWith(".")) continue;
        const file = prefix ? `${prefix}/${item.name}` : item.name;
        const target = path.join(folder, item.name);
        if (item.isSymbolicLink()) throw new Error(`不支持同步符号链接：${file}`);
        if (item.isDirectory()) { walk(target, file, depth + 1); continue; }
        if (!item.isFile() || !allowed(file)) continue;
        if (isHtml(file) && !managedHtml(readHead(target))) continue;
        safeTarget(file);
        const stat = fs.statSync(target);
        if (stat.size > LIMITS.fileBytes) throw new Error(`单文件超过 10 MiB：${file}`);
        const content = fs.readFileSync(target);
        validateTaskData(file, content, "本地");
        bytes += content.length;
        if (bytes > LIMITS.totalBytes || Object.keys(files).length >= LIMITS.files) throw new Error("笔记库超过 5000 个文件或 200 MiB，请缩小同步范围。");
        data[file] = content;
        files[file] = oidOf(content);
      }
    }
    walk(root);
    validatePaths(Object.keys(files));
    return { files, data };
  }

  async function init() {
    if (!fs.existsSync(path.join(gitdir, "HEAD"))) await git.init({ ...options, defaultBranch: "main" });
    await git.setConfig({ ...options, path: "remote.origin.fetch", value: "+refs/heads/*:refs/remotes/origin/*" });
  }

  async function connection() {
    if (!state.binding) throw new Error("请先绑定笔记仓库。");
    const token = await getToken();
    const { owner, repo } = state.binding;
    return { ...options, http, url: `https://github.com/${owner}/${repo}.git`,
      onAuth: () => ({ username: "x-access-token", password: token }),
      onAuthFailure: () => { throw new Error("GitHub 仓库认证失败，请重新连接并检查安装授权。"); } };
  }

  async function readRemote() {
    await init();
    const conn = await connection();
    let refs;
    try { refs = await git.listServerRefs(conn); }
    catch { throw new Error("读取 GitHub 分支失败，请检查网络和仓库授权。"); }
    const ref = `refs/heads/${state.binding.branch}`;
    const target = refs.find((item) => item.ref === ref);
    if (!target) {
      if (refs.some((item) => item.ref.startsWith("refs/heads/"))) throw new Error("远端分支不存在，请检查分支名称；首版不自动新建非空仓库的分支。");
      if (Object.keys(state.base).length) throw new Error("远端仓库历史已清空，已停止同步以避免误删笔记。");
      return { head: null, files: {}, entries: {}, data: {} };
    }
    try {
      await git.fetch({ ...conn, remote: "origin", ref: state.binding.branch, singleBranch: true, depth: 1, tags: false });
    } catch { throw new Error("下载 GitHub 仓库失败，请检查网络、分支和访问权限。"); }
    let head;
    try { head = await git.resolveRef({ ...options, ref: `refs/remotes/origin/${state.binding.branch}` }); }
    catch { throw new Error("无法读取下载后的分支，请重新预览。"); }
    const { commit } = await git.readCommit({ ...options, oid: head });
    const entries = Object.create(null), files = Object.create(null), data = Object.create(null);
    let bytes = 0, visited = 0;
    async function walk(oid, prefix = "", depth = 0) {
      if (depth > 60) throw new Error("仓库目录层级过深。");
      const { tree } = await git.readTree({ ...options, oid });
      for (const item of tree) {
        if (++visited > 20000) throw new Error("仓库条目过多，请使用专用笔记仓库。");
        if (/[\/\\\x00]/.test(item.path) || item.path === "." || item.path === "..") throw new Error("远端包含不安全路径，已停止同步。");
        const file = prefix ? `${prefix}/${item.path}` : item.path;
        if (item.type === "tree") { await walk(item.oid, file, depth + 1); continue; }
        entries[file] = { oid: item.oid, mode: item.mode, type: item.type };
        if (!allowed(file)) continue;
        validatePath(file);
        if (item.type !== "blob" || !["100644", "100755"].includes(String(item.mode))) throw new Error(`远端文件不是普通文件：${file}`);
        const { blob } = await git.readBlob({ ...options, oid: item.oid });
        if (isHtml(file) && !managedHtml(blob)) continue;
        if (blob.length > LIMITS.fileBytes) throw new Error(`远端文件超过 10 MiB：${file}`);
        validateTaskData(file, Buffer.from(blob), "远端");
        bytes += blob.length;
        if (bytes > LIMITS.totalBytes || Object.keys(files).length >= LIMITS.files) throw new Error("远端笔记超过 5000 个文件或 200 MiB。");
        files[file] = item.oid;
        data[file] = Buffer.from(blob);
      }
    }
    await walk(commit.tree);
    validatePaths(Object.keys(files));
    // PKB sensitive-directory guard on the remote tree, so a protected file
    // already pushed to GitHub by another device blocks download/merge here
    // too, not just local-root syncing. This reads at most one small
    // `_System/pkb.json` blob per candidate PKB root found in `entries`; it
    // never adds `.json` to the general EXTENSIONS allow-list used for
    // normal note content.
    await assertRemoteGovernorsAllowed({
      entries,
      localPkb: createPkbPolicy().locateGovernors(root).length > 0,
      label: "GitHub 远端",
      fetchManifestBlob: async (oid) => {
        const { blob } = await git.readBlob({ ...options, oid });
        return Buffer.from(blob);
      },
    });
    return { head, entries, files, data };
  }

  function same(left, right) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
  }

  function exportConflicts(conflicts, local, remote) {
    if (!conflicts.length) return null;
    const folder = path.join(directory, "conflicts", crypto.randomUUID());
    for (const file of conflicts) {
      for (const [side, snapshot] of [["local", local], ["remote", remote]]) {
        if (!snapshot.data[file]) continue;
        const target = path.join(folder, side, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, snapshot.data[file], { flag: "wx", mode: 0o600 });
      }
    }
    atomicJson(path.join(folder, "conflicts.json"), conflicts.map((file) => ({ path: file, localDeleted: !local.files[file], remoteDeleted: !remote.files[file] })));
    return folder;
  }

  function readPending() {
    if (!fs.existsSync(pendingFile)) return null;
    try {
      const pending = JSON.parse(fs.readFileSync(pendingFile, "utf8"));
      if (!pending.base || !pending.target || !Array.isArray(pending.changes) || !Array.isArray(pending.uploads) ||
          !pending.backup || typeof pending.backup !== "string" ||
          !inside(path.join(directory, "backups"), path.resolve(pending.backup))) throw new Error("invalid");
      validatePaths(Object.keys(pending.base));
      validatePaths(Object.keys(pending.target));
      for (const file of pending.changes) validatePath(file);
      if (pending.taskMergeBase !== undefined && (!/^[a-f0-9]{40}$/.test(pending.taskMergeBase) ||
          !pending.changes.includes(TASK_FILE) || !pending.target[TASK_FILE])) throw new Error("invalid-task-recovery");
      return pending;
    } catch { throw new Error("未完成同步的恢复记录损坏，请先检查同步备份，未修改笔记。"); }
  }

  // 上传成功但本地落盘中断时，只认领已经成功上传且本地仍相同的内容；
  // 未下载的文件仍用旧基准，避免下次把旧内容当成新修改上传。
  function effectiveBase(local, remote) {
    const pending = readPending();
    if (!pending) return state.base;
    const base = { ...pending.base };
    for (const file of new Set([...pending.uploads, ...pending.changes])) {
      const target = pending.target[file] || null;
      if ((remote.files[file] || null) === target && (local.files[file] || null) === target) {
        if (target) base[file] = target; else delete base[file];
      } else if (file === TASK_FILE && pending.taskMergeBase && (remote.files[file] === target || pending.taskMergePushed || pending.taskMergeInstalled)) {
        // A completed push may already have been followed by another device's
        // edits. Compare with the local version before the failed write, or
        // with the merged version if it was already installed locally.
        base[file] = pending.taskMergeInstalled || local.files[file] === target ? target : pending.taskMergeBase;
      }
    }
    return base;
  }

  function validateMerged(local, remote, plan) {
    // Case-only renames are ambiguous on Windows/macOS; do not write one path
    // and then accidentally delete its alias in the same synchronization.
    validatePaths([...new Set([...Object.keys(local.files), ...Object.keys(remote.files)])]);
    const merged = { ...remote.entries };
    for (const file of plan.uploads) merged[file] = { oid: plan.writeData?.[file] ? oidOf(plan.writeData[file]) : local.files[file], mode: "100644", type: "blob" };
    for (const item of plan.deletions) if (item.side === "remote") delete merged[item.path];
    // 非笔记文件在远端保持原样，但也不能与新笔记路径产生文件/目录冲突。
    validatePaths(Object.keys(merged));
    const synced = Object.keys(merged).filter(allowed);
    let bytes = 0;
    const mergedBytes = file => plan.writeData?.[file] ?? (merged[file].oid === local.files[file] ? local.data[file] : remote.data[file]);
    for (const file of synced) {
      const data = mergedBytes(file);
      if (data.length > LIMITS.fileBytes) throw new Error(`合并后单文件超过 10 MiB：${file}`);
      bytes += data.length;
    }
    if (synced.length > LIMITS.files || bytes > LIMITS.totalBytes) throw new Error("合并后笔记库超过 5000 个文件或 200 MiB。");
    for (const file of plan.downloads) safeTarget(file);
    for (const item of plan.deletions) if (item.side === "local") safeTarget(item.path);
    if (!plan.conflicts.length) {
      const mergedData = Object.create(null);
      for (const file of TASK_DATA_FILES) {
        if (merged[file]) mergedData[file] = mergedBytes(file);
      }
      const taskState = (data) => ({
        tasks: data[TASK_FILE] ? validateTaskData(TASK_FILE, data[TASK_FILE], "待同步") : [],
        projects: data[PROJECT_FILE] ? validateTaskData(PROJECT_FILE, data[PROJECT_FILE], "待同步") : [],
      });
      assertTaskReferences({ local: taskState(local.data), remote: taskState(remote.data), merged: taskState(mergedData) });
    }
    return merged;
  }

  function conflictOptions(p, file) {
    if (file === TASK_FILE && p.taskMerge) return ["tasks"];
    const bothExist = Boolean(p.local.files[file] && p.remote.files[file]);
    return ["local", "remote", ...(!TASK_DATA_FILES.has(file) ? ["both"] : []),
      ...(bothExist && path.posix.extname(file).toLowerCase() === ".md" ? ["combine"] : [])];
  }

  function describe(p) {
    return { id: p.id, uploads: p.uploads, downloads: p.downloads, deletions: p.deletions,
      conflicts: p.conflicts, conflictDirectory: p.conflictDirectory, resolutions: p.resolutions || [],
      taskMerge: p.taskMerge ? { automatic: p.taskMerge.automatic } : null,
      conflictDetails: p.conflicts.map((file) => ({ path: file, options: conflictOptions(p, file),
        ...(file === TASK_FILE && p.taskMerge ? { tasks: Array.from(p.taskMerge.conflicts.values(), task =>
          ({ id: task.id, title: task.title, localDeleted: !task.local, remoteDeleted: !task.remote })) } : {}),
        localDeleted: !p.local.files[file], remoteDeleted: !p.remote.files[file] })),
      counts: { uploads: p.uploads.length, downloads: p.downloads.length,
        deletions: p.deletions.length, conflicts: p.conflicts.length } };
  }

  function requirePreview(id) {
    if (!prepared || prepared.id !== id) throw new Error("预览已失效，请重新预览差异。");
    return prepared;
  }

  function inspectConflict({ previewId, path: file, taskId } = {}) {
    const p = requirePreview(previewId);
    if (!p.conflicts.includes(file)) throw new Error("此文件不在当前冲突列表中。");
    if (file === TASK_FILE && p.taskMerge) {
      const task = p.taskMerge.conflicts.get(taskId);
      if (!task) throw new Error("此任务不在当前冲突列表中。");
      return { path: file, taskId, local: describeTaskSide(task.base, task.local), remote: describeTaskSide(task.base, task.remote) };
    }
    const text = TASK_DATA_FILES.has(file) || [".md", ".html"].includes(path.posix.extname(file).toLowerCase());
    const side = (snapshot) => {
      const data = snapshot.data[file];
      if (!data) return { deleted: true };
      // Bound text excerpts and serve only supported raster images; never render
      // Markdown/HTML from a vault as executable content.
      const mime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }[path.posix.extname(file).toLowerCase()];
      return { deleted: false, bytes: data.length, text: text ? data.subarray(0, 16000).toString("utf8") : null,
        image: mime ? `data:${mime};base64,${data.toString("base64")}` : null,
        truncated: text && data.length > 16000 };
    };
    return { path: file, local: side(p.local), remote: side(p.remote) };
  }

  async function resolveConflicts({ previewId, resolutions } = {}) {
    return exclusive(async () => {
      const p = requirePreview(previewId);
      if (!p.conflicts.length || !Array.isArray(resolutions) || resolutions.length !== p.conflicts.length ||
          new Set(resolutions.map((item) => item?.path)).size !== p.conflicts.length) {
        throw new Error("请为每个冲突文件选择一种处理方式。");
      }
      for (const item of resolutions) {
        if (!p.conflicts.includes(item?.path) || !conflictOptions(p, item.path).includes(item.strategy)) {
          throw new Error("冲突文件或处理方式无效，请重新选择。");
        }
      }
      if (!same(scanLocal().files, p.local.files)) throw new Error("本地笔记已变化，请重新预览。");
      const next = { ...p, id: crypto.randomUUID(),
        uploads: [...p.uploads], downloads: [...p.downloads], deletions: [...p.deletions],
        conflicts: [], resolutions: [], writeData: { ...p.writeData } };
      const write = (file, data) => {
        next.uploads.push(file); next.downloads.push(file); next.writeData[file] = data;
      };
      for (const { path: file, strategy, tasks } of resolutions) {
        const resolution = { path: file, strategy };
        const l = p.local.data[file], r = p.remote.data[file];
        if (strategy === "tasks") {
          if (!Array.isArray(tasks)) throw new Error("请为每项冲突任务选择一个版本。");
          stageTaskMerge(next, tasks);
          for (const { id, strategy: choice } of tasks) {
            next.resolutions.push({ path: file, taskId: id, title: p.taskMerge.conflicts.get(id).title, strategy: choice });
          }
          continue;
        } else if (strategy === "combine") {
          write(file, Buffer.concat([l, Buffer.from("\n\n---\n\n## 远端版本（拼接保留）\n\n"), r]));
        } else if (strategy === "remote" || (strategy === "both" && !l)) {
          if (r) next.downloads.push(file); else next.deletions.push({ path: file, side: "local" });
        } else {
          if (l) next.uploads.push(file); else next.deletions.push({ path: file, side: "remote" });
          if (strategy === "both" && l && r) {
            const ext = path.posix.extname(file);
            const stem = file.slice(0, -ext.length);
            let copy;
            do { copy = `${stem}.remote-${crypto.randomUUID().slice(0, 8)}${ext}`; }
            while (Object.hasOwn(p.local.files, copy) || Object.hasOwn(next.writeData, copy) || Object.hasOwn(p.remote.entries, copy) || fs.existsSync(path.join(root, copy)));
            write(copy, r);
            resolution.copyPath = copy;
          }
        }
        next.resolutions.push(resolution);
      }
      // Validate all choices together, including task/project references, before
      // changing the prepared plan. Resolving only stages a plan, never files.
      validateMerged(p.local, p.remote, next);
      prepared = next;
      return describe(next);
    });
  }

  function stageTaskMerge(p, choices) {
    const bytes = finishTaskMerge(p.taskMerge, choices);
    p.writeData[TASK_FILE] = bytes;
    const oid = oidOf(bytes);
    if (p.local.files[TASK_FILE] !== oid) p.downloads.push(TASK_FILE);
    if (p.remote.files[TASK_FILE] !== oid) p.uploads.push(TASK_FILE);
  }

  async function prepareTaskMerge(p) {
    if (!p.conflicts.includes(TASK_FILE) || !p.local.data[TASK_FILE] || !p.remote.data[TASK_FILE]) return;
    const oid = p.base[TASK_FILE];
    if (!oid && !state.taskBaselineKnown) return;
    let baseBytes = null;
    if (oid) {
      // Existing installations already cache the last synced blob by OID.
      // If that object has been lost, keep both whole-file versions available.
      try {
        baseBytes = Buffer.from((await git.readBlob({ ...options, oid })).blob);
        if (oidOf(baseBytes) !== oid) return;
        validateTaskData(TASK_FILE, baseBytes, "基准");
      } catch { return; }
    }
    p.taskMerge = planTaskMerge(baseBytes, p.local.data[TASK_FILE], p.remote.data[TASK_FILE]);
    if (p.taskMerge && !p.taskMerge.conflicts.size) {
      p.conflicts = p.conflicts.filter(file => file !== TASK_FILE);
      stageTaskMerge(p);
    }
  }

  async function preview() {
    return exclusive(async () => {
      prepared = null;
      const remote = await readRemote();
      const local = scanLocal();
      const base = effectiveBase(local, remote);
      const plan = { id: crypto.randomUUID(), ...planChanges(base, local.files, remote.files),
        base, local, remote, writeData: Object.create(null) };
      await prepareTaskMerge(plan);
      validateMerged(local, remote, plan);
      plan.conflictDirectory = exportConflicts(plan.conflicts, local, remote);
      prepared = plan;
      return describe(prepared);
    });
  }

  async function writeTree(entries) {
    const tree = new Map();
    for (const [file, entry] of Object.entries(entries)) {
      const parts = file.split("/");
      let cursor = tree;
      for (const part of parts.slice(0, -1)) {
        if (!cursor.has(part)) cursor.set(part, new Map());
        cursor = cursor.get(part);
      }
      cursor.set(parts.at(-1), entry);
    }
    async function write(node) {
      const rows = [];
      for (const [name, entry] of node) rows.push(entry instanceof Map
        ? { path: name, mode: "040000", type: "tree", oid: await write(entry) }
        : { path: name, ...entry });
      return git.writeTree({ ...options, tree: rows });
    }
    return write(tree);
  }

  function applyFiles(pending, data, expected) {
    const current = scanLocal().files;
    const guarded = new Set(pending.changes);
    if (pending.changes.some(file => ["Journal/task-module.json", "Journal/zentask-projects.json"].includes(file))) {
      guarded.add("Journal/task-module.json"); guarded.add("Journal/zentask-projects.json");
    }
    if ([...guarded].some(file => current[file] !== expected[file])) {
      throw new Error("待下载的笔记在同步期间发生变化，请重新预览；已保留本地内容及同步备份。");
    }
    validatePaths([...new Set([...Object.keys(current), ...Object.keys(pending.target)])]);
    const applied = { ...current };
    for (const file of pending.changes) {
      if (pending.target[file]) applied[file] = pending.target[file]; else delete applied[file];
    }
    for (const file of pending.changes) safeTarget(file);
    try {
      // 不跨 await，避免应用自己的保存插入一批文件更新之间。
      for (const file of pending.changes) {
        const target = safeTarget(file);
        if (!pending.target[file]) { if (fs.existsSync(target)) fs.unlinkSync(target); continue; }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const temporary = path.join(path.dirname(target), `.dm-sync-${crypto.randomUUID()}.tmp`);
        try {
          fs.writeFileSync(temporary, data[file], { mode: 0o600, flag: "wx" });
          fs.renameSync(temporary, target);
          if (file === TASK_FILE && pending.taskMergeBase) {
            pending.taskMergeInstalled = true;
            atomicJson(pendingFile, pending);
          }
        } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      }
    } catch {
      throw new Error("远端可能已更新，但本地写入未完成。已保留备份和恢复记录，请修复目录权限后重新预览。");
    }
    return applied;
  }

  async function sync({ previewId, background = false } = {}) {
    return exclusive(async () => {
      const p = prepared;
      if (!p || p.id !== previewId) throw new Error("预览已失效，请重新预览差异。");
      prepared = null;
      if (p.conflicts.length) throw new Error("存在冲突，请先在界面选择处理方式。");
      const sourceLocal = p.local;
      if (!background && !same(scanLocal().files, sourceLocal.files)) throw new Error("本地笔记已变化，请重新预览。");
      const remote = await readRemote();
      if (remote.head !== p.remote.head) throw new Error("远端已变化，请重新预览，不会覆盖其他电脑的提交。");
      const merged = validateMerged(p.local, remote, p);
      const target = Object.create(null);
      for (const [file, entry] of Object.entries(merged)) if (allowed(file)) target[file] = entry.oid;
      const changes = [...p.downloads, ...p.deletions.filter((item) => item.side === "local").map((item) => item.path)];
      const outgoing = [...p.uploads, ...p.deletions.filter((item) => item.side === "remote").map((item) => item.path)];
      if (!changes.length && !outgoing.length) {
        const localChanges = !same(scanLocal().files, target);
        const next = { ...state, base: target, taskBaselineKnown: true, lastSync: new Date().toISOString(), commit: remote.head };
        atomicJson(stateFile, next);
        state = next;
        if (fs.existsSync(pendingFile)) fs.unlinkSync(pendingFile);
        return { lastSync: state.lastSync, uploaded: 0, downloaded: 0, deleted: 0, localChanges };
      }
      const backup = path.join(directory, "backups", crypto.randomUUID());
      // 保存整份同步范围快照，包括即将上传和删除的笔记。
      for (const [file, data] of Object.entries(sourceLocal.data)) {
        const dest = path.join(backup, "local", file);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data, { flag: "wx", mode: 0o600 });
      }
      const pending = { base: p.base, target, changes, uploads: outgoing, backup, remoteHead: remote.head };
      if (p.taskMerge && changes.includes(TASK_FILE)) {
        pending.taskMergeBase = await git.writeBlob({ ...options, blob: sourceLocal.data[TASK_FILE] });
      }
      atomicJson(path.join(backup, "manifest.json"), pending);
      atomicJson(pendingFile, pending);
      let head = remote.head;
      if (outgoing.length) {
        for (const file of p.uploads) await git.writeBlob({ ...options, blob: p.writeData[file] ?? p.local.data[file] });
        const tree = await writeTree(merged);
        const timestamp = Math.floor(Date.now() / 1000);
        const author = { name: "DanceMonkey Notes", email: "notes@dancemonkey.local", timestamp, timezoneOffset: 0 };
        head = await git.writeCommit({ ...options, commit: { tree, parent: remote.head ? [remote.head] : [],
          author, committer: author, message: "Sync notes with DanceMonkey\n" } });
        await git.writeRef({ ...options, ref: `refs/heads/${state.binding.branch}`, value: head, force: true });
        // Upload the captured snapshot; edits made meanwhile stay local for the next sync.
        try {
          const result = await git.push({ ...await connection(), remote: "origin", ref: state.binding.branch, remoteRef: state.binding.branch, force: false });
          if (result.error || result.ok === false) throw new Error("push-rejected");
        } catch { throw new Error("上传未确认成功（可能是远端并发更新、分支保护或网络中断）。本地笔记未被覆盖，请重新预览。"); }
        if (pending.taskMergeBase) {
          pending.taskMergePushed = true;
          atomicJson(pendingFile, pending);
        }
      }
      const commit = () => {
        const applied = applyFiles(pending, { ...remote.data, ...p.writeData }, sourceLocal.files);
        if (!same(scanLocal().files, applied)) throw new Error("同步落盘后检测到外部修改，已保留恢复记录，请重新预览。");
        const next = { ...state, base: target, taskBaselineKnown: true, lastSync: new Date().toISOString(), commit: head };
        atomicJson(stateFile, next);
        state = next;
        fs.unlinkSync(pendingFile);
        return { lastSync: state.lastSync, backupDirectory: backup, uploaded: p.uploads.length,
          downloaded: p.downloads.length, deleted: p.deletions.length, localChanges: !same(applied, target) };
      };
      // Network and backup work is finished before editors are coordinated.
      return changes.length ? withLocalCommit(commit) : commit();
    });
  }

  function configure({ owner, repo, branch = "main" } = {}) {
    if (busy) throw new Error("同步期间不能更改仓库。");
    if (error) throw new Error(error);
    owner = String(owner || "").trim(); repo = String(repo || "").trim(); branch = String(branch || "").trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner) || !/^[a-zA-Z0-9_.-]{1,100}$/.test(repo) || [".", ".."].includes(repo)) throw new Error("仓库 owner 或名称无效。");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch) || /\.\.|\/\/|@\{|\.lock(?:\/|$)|[/.]$/.test(branch) || branch.split("/").some((part) => part.startsWith("."))) throw new Error("分支名称无效。");
    const binding = { owner, repo, branch };
    if (state.binding && JSON.stringify(state.binding) !== JSON.stringify(binding)) {
      throw new Error("首版不支持直接更换已绑定仓库或分支，以免把现有笔记意外上传到另一个仓库。");
    }
    const next = { ...state, binding };
    atomicJson(stateFile, next);
    state = next;
    prepared = null;
    return status();
  }

  return { status, configure, preview, inspectConflict, resolveConflicts, sync };
}

module.exports = { createGitHubSync, planChanges, validatePath, validatePaths, LIMITS };
