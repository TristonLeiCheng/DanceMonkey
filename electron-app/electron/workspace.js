const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { getPkbPaths, createPkb } = require("./pkb");
const notesHome = require("../src/notes-home");
const noteAppearance = require("../src/note-appearance");
const quickNoteTypes = require('../src/quick-note-types');
const { inspectWorkspace, linkMention } = require('./note-inspector');
const { cleanSources, withLinks } = require('../src/note-references');
const noteFormats = require('../src/note-formats');
const htmlNotes = require('../src/html-note-model');
const noteImages = require('./note-images');
const { createNoteVersions } = require('./note-versions');

function noteMetadata(target, stat) {
  const fallback = { createdAt: stat.birthtimeMs > 0 ? stat.birthtimeMs : null, createdAtSource: "filesystem" };
  const buffer = Buffer.alloc(8192);
  let fd;
  let head;
  try { fd = fs.openSync(target, "r"); head = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString("utf8"); }
  catch { return fallback; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  const header = noteFormats.isHtmlNote(target)
    ? head.match(/<script\s+type=["']application\/yaml["']\s+id=["']dm-metadata["']\s*>\r?\n?([\s\S]*?)<\/script\s*>/i)?.[1]
    : head.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  if (!header) return fallback;
  const scalar = (key) => {
    const value = header.match(new RegExp(`^${key}:[ \\t]*([^\\r\\n]*)$`, "m"))?.[1]?.trim();
    if (!value) return "";
    if (value.startsWith('"')) { try { return JSON.parse(value); } catch { return ""; } }
    return value.replace(/^'(.*)'$/, "$1");
  };
  const created = scalar("created") || scalar("createdAt");
  const date = typeof created === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(created) ? Date.parse(created) : NaN;
  const title = scalar("title");
  return { ...fallback, ...(Number.isFinite(date) ? { createdAt: date, createdAtSource: "metadata" } : {}),
    ...(typeof title === "string" && title ? { title } : {}) };
}

const QUICK_NOTE_MARKER = /^<!-- lumen-quick-note:([^\s>]+) -->\r?\n?/i;
const QUICK_NOTE_MARKERS = /^(?:<!-- lumen-quick-note:[^\s>]+ -->\r?\n?)+/i;
const QUICK_NOTE_TYPE_MARKER = /^<!-- dm-quick-note-type:(quick|meeting|idea) -->\r?\n?/i;

function writeAtomic(target, content) {
  const temporary = path.join(path.dirname(target), `.dm-write-${crypto.randomUUID()}.tmp`);
  try {
    const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600;
    fs.writeFileSync(temporary, content, { encoding: "utf8", flag: "wx", mode });
    fs.renameSync(temporary, target);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function createWorkspace(notesRootPath, { initializeQuickNotes = true, noteHistory } = {}) {
  fs.mkdirSync(path.resolve(notesRootPath), { recursive: true });
  const root = fs.realpathSync(path.resolve(notesRootPath));

  // Resolved dynamically (not cached at creation time) because a PKB
  // manifest may be initialized after this workspace object already exists,
  // which should immediately redirect where quick notes live.
  function quickNotesFolder() {
    return getPkbPaths(root).quickNotes;
  }

  function quickNotesRootDir() {
    return path.join(root, quickNotesFolder());
  }

  function initializedPkb() {
    return createPkb(root).status().initialized;
  }

  function quickNoteRoots() {
    const base = quickNotesFolder();
    return initializedPkb() ? [...new Set([base, "00_Inbox/quick-notes", "Journal/Stickies", "Stickies"])] : [base];
  }

  function ensureRoot() {
    fs.mkdirSync(root, { recursive: true });
    resolveSafe(quickNotesFolder());
    fs.mkdirSync(quickNotesRootDir(), { recursive: true });
  }

  function resolveSafe(relativePath = "") {
    const normalized = String(relativePath).replaceAll("\\", "/").replace(/^\/+/, "");
    const resolved = path.resolve(root, normalized);
    const rootResolved = path.resolve(root);
    if (resolved !== rootResolved && !resolved.startsWith(`${rootResolved}${path.sep}`)) {
      throw new Error("非法路径");
    }
    const segments = path.relative(root, resolved).split(path.sep).filter(Boolean);
    let current = root;
    if (fs.lstatSync(root).isSymbolicLink()) throw new Error("笔记库不能是符号链接");
    for (const segment of segments) {
      if (segment.toLowerCase() === ".git") throw new Error("不能访问 Git 内部文件");
      current = path.join(current, segment);
      try {
        if (fs.lstatSync(current).isSymbolicLink()) throw new Error("不支持符号链接笔记路径");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return resolved;
  }

  function safeName(name, type, format = "md") {
    let value = String(name || "").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-");
    value = value.replace(/^\.+/, "").replace(/[. ]+$/, "");
    if (!value) value = type === "folder" ? "新建文件夹" : "未命名笔记";
    // The chosen format decides the extension; a typed ".md"/".html" never converts a note.
    if (type === "file") value = noteFormats.withExtension(noteFormats.stripExtension(value).replace(/[. ]+$/, "") || "未命名笔记", format);
    return value;
  }

  function uniquePath(parentRelative, name, type, format) {
    const parent = resolveSafe(parentRelative);
    const parsed = path.parse(safeName(name, type, format));
    let candidate = path.join(parent, parsed.base);
    let index = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.join(parent, `${parsed.name} ${index}${parsed.ext}`);
      index += 1;
    }
    return candidate;
  }

  function toRelative(absolutePath) {
    return path.relative(root, absolutePath).replaceAll("\\", "/");
  }

  const appearanceFile = ".dm-note-appearance.json";
  function readAppearances(strict = false) {
    try {
      const target = resolveSafe(appearanceFile);
      if (!fs.existsSync(target)) return Object.create(null);
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid metadata");
      const result = Object.create(null);
      for (const [key, value] of Object.entries(parsed)) result[key] = noteAppearance.normalize(value);
      return result;
    } catch (error) {
      if (strict) throw new Error(`无法读取笔记外观设置：${error.message}`);
      return Object.create(null);
    }
  }

  function writeAppearances(values) {
    writeAtomic(resolveSafe(appearanceFile), JSON.stringify(values, null, 2) + "\n");
  }

  function remapAppearances(values, from, to) {
    const result = Object.create(null);
    for (const [key, value] of Object.entries(values)) {
      if (key === from || key.startsWith(`${from}/`)) {
        if (to !== null) result[to + key.slice(from.length)] = value;
      } else result[key] = value;
    }
    return result;
  }

  function renameWithAppearance(source, target) {
    const values = readAppearances(true);
    const from = toRelative(source), to = toRelative(target);
    const changed = Object.keys(values).some(key => key === from || key.startsWith(`${from}/`));
    const migration = noteHistory?.prepareRelocation(root, from, to);
    let moved = false;
    try {
      fs.renameSync(source, target); moved = true;
      if (changed) writeAppearances(remapAppearances(values, from, to));
      migration?.commit();
    } catch (error) {
      try {
        if (moved) fs.renameSync(target, source);
        if (changed) writeAppearances(values);
        migration?.rollback();
      } catch (rollbackError) { throw new Error(`笔记移动未完成，恢复记录已保留：${error.message}；${rollbackError.message}`); }
      throw error;
    }
  }

  function trackHistory(relativePath) {
    // A bookkeeping failure must not turn a successful Markdown save into an
    // apparent failed save. Opening the AI sidebar also refreshes identities.
    try { noteHistory?.track(root, relativePath); } catch (error) { console.warn('笔记 AI 文件标识更新失败：', error.message); }
  }

  function readTree(directory = root, appearances = readAppearances()) {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    return entries
      // .dancemonkey holds app data such as note history; never part of the note tree.
      .filter((entry) => ![".git", ".dancemonkey"].includes(entry.name.toLowerCase()) && !entry.isSymbolicLink() &&
        (entry.isDirectory() || (entry.isFile() && noteFormats.isNotePath(entry.name))))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
      })
      .map((entry) => {
        const absolute = path.join(directory, entry.name);
        const relative = toRelative(absolute);
        if (entry.isDirectory()) {
          return {
            type: "folder",
            name: entry.name,
            path: relative,
            appearance: appearances[relative],
            children: readTree(absolute, appearances),
          };
        }
        const stat = fs.statSync(absolute);
        return {
          type: "file",
          name: entry.name,
          path: relative,
          format: noteFormats.formatOf(entry.name),
          appearance: appearances[relative],
          updatedAt: stat.mtimeMs,
          size: stat.size,
          ...noteMetadata(absolute, stat),
        };
      });
  }

  function isQuickNote(absolutePath) {
    return quickNoteRoots().some(folder => {
      const relative = path.relative(resolveSafe(folder), absolutePath);
      return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
  }

  function parseQuickNote(raw, fallbackId = null) {
    const match = String(raw).match(QUICK_NOTE_MARKER);
    const withoutId = String(raw).replace(QUICK_NOTE_MARKERS, "");
    const type = match && withoutId.match(QUICK_NOTE_TYPE_MARKER);
    return {
      id: match?.[1] || fallbackId || crypto.randomUUID(),
      noteType: type?.[1]?.toLowerCase(),
      body: type ? withoutId.replace(QUICK_NOTE_TYPE_MARKER, "") : withoutId,
    };
  }

  function quickNoteId(absolutePath) {
    return crypto
      .createHash("sha256")
      .update(toRelative(absolutePath).toLowerCase())
      .digest("hex")
      .slice(0, 24);
  }

  function quickNoteRaw(id, body, type) {
    return `<!-- lumen-quick-note:${id} -->\n${type ? `<!-- dm-quick-note-type:${type} -->\n` : ""}${String(body)}`;
  }

  function readQuickNote(absolutePath) {
    const raw = fs.readFileSync(absolutePath, "utf8");
    return parseQuickNote(raw, quickNoteId(absolutePath));
  }

  function listQuickNotes() {
    ensureRoot();
    const locations = quickNoteRoots().flatMap(base => [
      { folder: base, type: quickNoteTypes.get('quick'), legacy: true },
      ...quickNoteTypes.types.map(type => ({ folder: `${base}/${type.folder}`, type }))
    ]).filter((location, index, all) => all.findIndex(item => item.folder === location.folder) === index);
    return locations.flatMap(({ folder, type, legacy }) => {
      const directory = resolveSafe(folder);
      if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) return [];
      return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => {
        const absolute = path.join(directory, entry.name);
        const parsed = readQuickNote(absolute);
        const stat = fs.statSync(absolute);
        const title = path.parse(entry.name).name;
        const category = legacy ? quickNoteTypes.types.find(type => type.label === title) || type : type;
        return {
          id: parsed.id,
          filePath: toRelative(absolute),
          notebookId: "inbox",
          noteType: parsed.noteType || category.id,
          title,
          body: parsed.body,
          createdAt: stat.birthtimeMs || stat.mtimeMs,
          updatedAt: stat.mtimeMs,
        };
      });
    })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function syncQuickNotes(notes) {
    for (const note of notes) {
      if (note.noteType !== undefined && !quickNoteTypes.types.some(type => type.id === note.noteType)) throw new Error('无效的快速笔记类型');
    }
    ensureRoot();
    const listed = listQuickNotes();
    const existing = new Map(listed.map((note) => [note.id, note]));
    if (existing.size !== listed.length) throw new Error('快速笔记存在重复 ID，请先检查重复文件，未修改笔记。');
    const synced = [];

    for (const note of notes) {
      const current = existing.get(note.id);
      const type = quickNoteTypes.get(note.noteType || current?.noteType);
      const changed = !current || note.title !== current.title || note.body !== current.body || type.id !== current.noteType;
      // Existing PKB notes keep their directory: moving them on an ordinary
      // keystroke would break links from other Markdown files.
      const flat = initializedPkb();
      const parent = current && (flat || !changed) ? toRelative(path.dirname(resolveSafe(current.filePath)))
        : flat ? quickNotesFolder() : `${quickNotesFolder()}/${type.folder}`;
      fs.mkdirSync(resolveSafe(parent), { recursive: true });
      let absolute;
      if (current) {
        absolute = resolveSafe(current.filePath);
        const wantedName = safeName(note.title || "未命名便签", "file");
        if (path.basename(absolute) !== wantedName || toRelative(path.dirname(absolute)) !== parent) {
          const target = uniquePath(parent, note.title || "未命名便签", "file");
          renameWithAppearance(absolute, target);
          absolute = target;
        }
      } else {
        absolute = uniquePath(parent, note.title || "未命名便签", "file");
      }

      const existingRaw = fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : "";
      // New notes must persist the renderer's ID. A path-derived ID also needs
      // pinning on rename, otherwise the next keystroke looks like a new note.
      // Leave existing plain Markdown untouched when its path stays the same.
      const wantedContent = !current || current.filePath !== toRelative(absolute) || QUICK_NOTE_MARKER.test(existingRaw) || (flat && changed)
        ? quickNoteRaw(note.id, note.body, flat ? type.id : current ? readQuickNote(absolute).noteType : undefined)
        : String(note.body);
      const currentContent = fs.existsSync(absolute)
          ? existingRaw
        : null;
      if (currentContent !== wantedContent) {
        noteHistory?.beforeWrite({ root, list: () => readTree() }, toRelative(absolute));
        writeAtomic(absolute, wantedContent);
        trackHistory(toRelative(absolute));
      }
      const stat = fs.statSync(absolute);
      synced.push({
        ...note,
        filePath: toRelative(absolute),
        notebookId: "inbox",
        noteType: type.id,
        title: path.parse(absolute).name,
        updatedAt: stat.mtimeMs,
      });
    }

    return synced.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  if (initializeQuickNotes) ensureRoot();
  const versions = createNoteVersions(root);
  // History must never turn a successful save into a failed one.
  function snapshotQuietly(relative, content, options) {
    try { return versions.snapshot(relative, content, options); } catch (error) { console.warn('笔记历史版本保存失败：', error.message); return null; }
  }

  return {
    root,
    inspect(relativePath, content) { return inspectWorkspace(this, relativePath, content); },
    /** Links the first unlinked mention of `targetPath` inside `sourcePath`. */
    linkMention(sourcePath, targetPath) { return linkMention(this, sourcePath, targetPath); },
    list() {
      ensureRoot();
      return readTree();
    },
    read(relativePath) {
      const target = resolveSafe(relativePath);
      if (!noteFormats.isNotePath(target)) throw new Error("仅支持 Markdown 或 HTML 笔记");
      const raw = fs.readFileSync(target, "utf8");
      return isQuickNote(target) ? parseQuickNote(raw).body : raw;
    },
    write(relativePath, content) {
      const target = resolveSafe(relativePath);
      if (!noteFormats.isNotePath(target)) throw new Error("仅支持 Markdown 或 HTML 笔记");
      if (!fs.existsSync(target)) noteHistory?.reconcile({ root, list: () => readTree() });
      noteHistory?.beforeWrite({ root, list: () => readTree() }, toRelative(target));
      if (fs.existsSync(target)) snapshotQuietly(toRelative(target), fs.readFileSync(target, 'utf8'));
      if (isQuickNote(target)) {
        const existing = fs.existsSync(target)
          ? readQuickNote(target)
          : { id: quickNoteId(target) };
        const raw = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
        writeAtomic(target, QUICK_NOTE_MARKER.test(raw) ? quickNoteRaw(existing.id, content, existing.noteType) : String(content));
      } else {
        writeAtomic(target, String(content));
      }
      trackHistory(toRelative(target));
      return { path: toRelative(target), updatedAt: fs.statSync(target).mtimeMs };
    },
    createFile(parentRelative, name, format = "md") {
      noteHistory?.reconcile({ root, list: () => readTree() });
      const target = uniquePath(parentRelative, name, "file", noteFormats.normalizeFormat(format));
      const title = path.parse(target).name;
      writeAtomic(target, noteFormats.isHtmlNote(target)
        ? htmlNotes.composeFile({ title, body: `<h1>${htmlNotes.escapeHtml(title)}</h1><p></p>` })
        : `# ${title}\n\n`);
      return toRelative(target);
    },
    createNote({ type, title, format = "md" } = {}) {
      format = noteFormats.normalizeFormat(format);
      noteHistory?.reconcile({ root, list: () => readTree() });
      const kind = notesHome.kind(type);
      getPkbPaths(root); // Refuse a corrupt manifest instead of silently changing routing.
      const pkb = createPkb(root);
      const initialized = pkb.status().initialized;
      const resolvedTitle = String(title || "").replace(/[\r\n\x00-\x1f]+/g, " ").trim().slice(0, 120) ||
        (type === "daily" ? notesHome.localDay() : `未命名${kind.label}`);
      if (initialized && type !== "blank") return pkb.createNote({ type, title: resolvedTitle, format });
      const parent = initialized ? "" : kind.folder;
      const folder = resolveSafe(parent);
      fs.mkdirSync(folder, { recursive: true });
      const target = uniquePath(parent, resolvedTitle, "file", format);
      const markdown = notesHome.compose(type, resolvedTitle, crypto.randomUUID());
      fs.writeFileSync(target, format === "html" ? htmlNotes.fromMarkdown(markdown, resolvedTitle) : markdown, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return { path: toRelative(target) };
    },
    // AI output goes to the PKB output folders when initialized, otherwise to a plain top-level folder.
    createAiNote({ title, body, sources, kind = "insight", source = "DM 项目 AI 助手", project = "" } = {}) {
      const cleanTitle = String(title || "").replace(/[\r\n\x00-\x1f]+/g, " ").trim().slice(0, 80) || "AI 输出";
      const parent = initializedPkb() ? `90_AI/91_Outputs/${kind === "digest" ? "digests" : "insights"}` : "AI 输出";
      fs.mkdirSync(resolveSafe(parent), { recursive: true });
      const target = uniquePath(parent, cleanTitle, "file");
      const now = new Date();
      const front = ["---", `id: ${JSON.stringify(crypto.randomUUID())}`, `type: ${JSON.stringify("ai-output")}`, `title: ${JSON.stringify(cleanTitle)}`,
        `created: ${JSON.stringify(now.toISOString())}`, `source: ${JSON.stringify(String(source))}`, ...(project ? [`project: ${JSON.stringify(String(project))}`] : []), "---"];
      const references = cleanSources(sources);
      const linkedBody = withLinks(String(body || '').trim(), references, toRelative(target));
      const bibliography = references.length ? ['\n## 引用笔记', ...references.map(item => `- [${item.id}] ${withLinks(`[${item.id}]`, references, toRelative(target))}`)] : [];
      const content = [...front, "", `# ${cleanTitle}`, "", "> 由 AI 根据项目数据生成，可能不准确，请核对后使用。", "", linkedBody, ...bibliography, ""].join("\n");
      fs.writeFileSync(target, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return { path: toRelative(target) };
    },
    createFolder(parentRelative, name) {
      const target = uniquePath(parentRelative, name, "folder");
      fs.mkdirSync(target, { recursive: false });
      return toRelative(target);
    },
    getAppearance(relativePath) {
      const target = resolveSafe(relativePath);
      return noteAppearance.get({ appearance: readAppearances()[toRelative(target)] });
    },
    setAppearance(relativePath, value) {
      const target = resolveSafe(relativePath);
      const stat = fs.statSync(target);
      if (target === root || (!stat.isDirectory() && !(stat.isFile() && noteFormats.isNotePath(target)))) {
        throw new Error("仅支持为笔记文件夹和笔记设置外观");
      }
      const appearance = noteAppearance.normalize(value);
      const values = readAppearances(true);
      const key = toRelative(target);
      if (appearance.color || appearance.backgroundColor || appearance.emoji) values[key] = appearance;
      else delete values[key];
      writeAppearances(values);
      return appearance;
    },
    rename(relativePath, newName) {
      noteHistory?.reconcile({ root, list: () => readTree() });
      const source = resolveSafe(relativePath);
      if (source === root) throw new Error('不能移动或重命名笔记库根目录');
      const type = fs.statSync(source).isDirectory() ? "folder" : "file";
      const parent = typeof newName === 'object' && newName !== null ? newName.parent : toRelative(path.dirname(source));
      const name = typeof newName === 'object' && newName !== null ? newName.name : newName;
      if (typeof parent !== 'string' || !fs.statSync(resolveSafe(parent)).isDirectory()) throw new Error('请选择有效的目标文件夹');
      const folder = resolveSafe(parent);
      if (type === 'folder' && (folder === source || folder.startsWith(source + path.sep))) throw new Error('不能把文件夹移入自身或子文件夹');
      const format = noteFormats.formatOf(source) || "md";
      if (folder === path.dirname(source) && safeName(name, type, format) === path.basename(source)) return toRelative(source);
      const target = uniquePath(parent, name, type, format);
      // A note moving to another folder takes its images along (copied when a
      // note left behind still uses them). Copy first, move the note, then remove
      // originals, so a failure at any step never loses an image.
      const plan = type === 'file' ? noteImages.planImageMove({ root, notePath: source, fromDir: path.dirname(source), toDir: path.dirname(target),
        isNote: noteFormats.isNotePath, readNote: file => fs.readFileSync(file, 'utf8') }) : null;
      const copied = [];
      const undoCopies = () => { for (const file of copied.reverse()) { try { fs.unlinkSync(file); } catch {} } };
      try {
        for (const op of plan?.ops || []) {
          if (op.reuse) continue;
          fs.mkdirSync(path.dirname(op.to), { recursive: true });
          fs.copyFileSync(op.from, op.to, fs.constants.COPYFILE_EXCL); copied.push(op.to);
        }
      } catch (error) { undoCopies(); throw new Error(`图片复制失败，笔记未移动：${error.message}`); }
      try { renameWithAppearance(source, target); } catch (error) { undoCopies(); throw error; }
      try { versions.relocate(toRelative(source), toRelative(target)); } catch (error) { console.warn('笔记历史版本迁移失败：', error.message); }
      if (plan?.renames.size) writeAtomic(target, noteImages.rewriteReferences(fs.readFileSync(target, 'utf8'), plan.renames));
      for (const op of plan?.ops || []) if (!op.keep) { try { fs.unlinkSync(op.from); } catch {} }
      return toRelative(target);
    },
    /** Version history of a note (newest first). */
    listVersions(relativePath) { const target = resolveSafe(relativePath); this.read(relativePath); return versions.list(toRelative(target)); },
    readVersion(relativePath, id) { const target = resolveSafe(relativePath); this.read(relativePath); return versions.read(toRelative(target), id); },
    /** Forces a snapshot of what is on disk now (before AI writes or a restore). */
    snapshotVersion(relativePath, reason) {
      const target = resolveSafe(relativePath); this.read(relativePath);
      return snapshotQuietly(toRelative(target), fs.readFileSync(target, 'utf8'), { reason, force: true });
    },
    /**
     * Images in `images/` folders that no note references. Images changed in the
     * last 10 minutes are skipped: a just-pasted image may belong to an unsaved edit.
     */
    unusedImages({ now = Date.now(), graceMs = 10 * 60 * 1000 } = {}) {
      const notes = [], images = [];
      const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
          const absolute = path.join(directory, entry.name);
          if (entry.isDirectory()) walk(absolute);
          else if (entry.isFile() && noteFormats.isNotePath(entry.name)) notes.push(absolute);
          else if (entry.isFile() && path.basename(directory) === 'images' && noteImages.IMAGE_FILE.test(entry.name)) images.push(absolute);
        }
      };
      walk(root);
      const used = new Set();
      for (const note of notes) {
        let text; try { text = fs.readFileSync(note, 'utf8'); } catch { continue; }
        for (const ref of noteImages.imageReferences(text)) used.add(path.resolve(path.dirname(note), ref.path));
      }
      return images.filter(file => !used.has(file)).map(file => ({ file, stat: fs.statSync(file) }))
        .filter(({ stat }) => now - stat.mtimeMs >= graceMs)
        .map(({ file, stat }) => ({ path: toRelative(file), size: stat.size, updatedAt: stat.mtimeMs }))
        .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
    },
    /** Re-checks each requested image against a fresh scan; only still-unused ones are returned. */
    confirmUnusedImages(paths) {
      if (!Array.isArray(paths) || paths.length > 5000) throw new Error('无效的图片列表');
      const unused = new Set(this.unusedImages().map(item => item.path));
      return paths.filter(item => typeof item === 'string' && unused.has(item)).map(item => resolveSafe(item));
    },
    remove(relativePath) {
      const target = resolveSafe(relativePath);
      if (target === path.resolve(root)) throw new Error("不能删除知识库根目录");
      const values = readAppearances(true);
      const next = remapAppearances(values, toRelative(target), null);
      const changed = Object.keys(values).length !== Object.keys(next).length;
      if (changed) writeAppearances(next);
      try { fs.rmSync(target, { recursive: true, force: false }); }
      catch (error) { if (changed) writeAppearances(values); throw error; }
      return true;
    },
    get quickNotesFolder() {
      return quickNotesFolder();
    },
    listQuickNotes,
    syncQuickNotes,
  };
}

module.exports = { createWorkspace, writeAtomic, noteMetadata };
