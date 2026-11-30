const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createHash } = require("node:crypto");
const { createBookmarksStore } = require("./bookmarks-store");
const bookmarkModel = require("../src/bookmarks-model");

const execFileAsync = promisify(execFile);
const DETECT_TTL_MS = 5 * 60 * 1000;

function loadDefaultLinks() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(__dirname, "default-quick-links.json"), "utf8"),
    );
  } catch {
    return [];
  }
}

function isLikelyLocalPath(target) {
  const value = String(target || "");
  if (!value || /^https?:\/\//i.test(value)) return false;
  if (value.startsWith("\\\\")) return false;
  return /^[a-zA-Z]:\\/.test(value);
}

function pathExistsFast(target, category = "") {
  if (!target) return false;
  if (/^https?:\/\//i.test(target)) return true;
  // 离线映射盘 / UNC 的 existsSync 可能阻塞主进程数十秒
  if (category === "network" || String(target).startsWith("\\\\")) return true;
  try {
    return fs.existsSync(target);
  } catch {
    return false;
  }
}

async function runPowerShell(script, timeout = 4000) {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout, maxBuffer: 1024 * 1024 },
  );
  return String(stdout || "").trim();
}

async function readOneDriveFromRegistry() {
  try {
    const script = `
$ErrorActionPreference='SilentlyContinue'
$root='HKCU:\\Software\\Microsoft\\OneDrive\\Accounts'
if (-not (Test-Path $root)) { '[]'; exit 0 }
$items=@()
Get-ChildItem $root | ForEach-Object {
  $folder = (Get-ItemProperty $_.PSPath -Name UserFolder -ErrorAction SilentlyContinue).UserFolder
  $name = (Get-ItemProperty $_.PSPath -Name DisplayName -ErrorAction SilentlyContinue).DisplayName
  if ($folder) {
    $items += [pscustomobject]@{ folder=$folder; name=($(if($name){$name}else{$_.PSChildName})) }
  }
}
if ($items.Count -eq 0) { '[]' } else { $items | ConvertTo-Json -Compress }
`;
    const out = await runPowerShell(script, 4000);
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function detectNetworkDrives() {
  try {
    // 只用 Get-PSDrive 的 DisplayRoot，避免对每个盘跑 Get-CimInstance（很慢且易卡）
    const script = `
$ErrorActionPreference='SilentlyContinue'
Get-PSDrive -PSProvider FileSystem |
  Where-Object { $_.DisplayRoot -like '\\\\*' } |
  ForEach-Object {
    [pscustomobject]@{
      root = $_.Root
      label = $(if ($_.Description) { $_.Description } else { '网络驱动器' })
    }
  } | ConvertTo-Json -Compress
`;
    const out = await runPowerShell(script, 4000);
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function createQuickAccessService(configStore, electronShell, knownPaths) {
  const defaults = loadDefaultLinks();
  const bookmarks = createBookmarksStore(configStore, defaults);
  let cachedDetected = null;
  let cachedAt = 0;
  let detectPromise = null;

  function buildFastDetected() {
    const candidates = [];
    const profile = os.homedir();
    const push = (name, target, category) => {
      if (target) candidates.push([name, target, category]);
    };

    push("桌面", knownPaths.desktop, "local");
    push("文档", knownPaths.documents, "local");
    push("下载", knownPaths.downloads, "local");
    push("OneDrive", process.env.OneDrive, "onedrive");
    push("OneDrive 企业版", process.env.OneDriveCommercial, "onedrive");

    for (const name of ["OneDrive", "OneDrive - Personal"]) {
      push(name, path.join(profile, name), "onedrive");
    }
    try {
      for (const dir of fs.readdirSync(profile, { withFileTypes: true })) {
        if (dir.isDirectory() && dir.name.startsWith("OneDrive - ")) {
          push(dir.name, path.join(profile, dir.name), "onedrive");
        }
      }
    } catch {}

    return finalizeDetected(candidates);
  }

  function finalizeDetected(candidates) {
    const seen = new Set();
    return candidates
      .filter(([, target, category]) => target && pathExistsFast(target, category))
      .filter(([, target]) => {
        let key;
        try {
          key = isLikelyLocalPath(target)
            ? path.resolve(target).toLowerCase()
            : String(target).toLowerCase();
        } catch {
          key = String(target).toLowerCase();
        }
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map(([name, target, category]) => ({
        id: `detected-${createHash("sha256").update(target).digest("hex").slice(0, 20)}`,
        name,
        path: target,
        category,
        description: "",
        group: "",
        clickCount: 0,
        lastClicked: null,
        pinned: false,
        detected: true,
      }));
  }

  async function buildFullDetected() {
    const candidates = [];
    const profile = os.homedir();
    const push = (name, target, category) => {
      if (target) candidates.push([name, target, category]);
    };

    push("桌面", knownPaths.desktop, "local");
    push("文档", knownPaths.documents, "local");
    push("下载", knownPaths.downloads, "local");
    push("OneDrive", process.env.OneDrive, "onedrive");
    push("OneDrive 企业版", process.env.OneDriveCommercial, "onedrive");
    for (const name of ["OneDrive", "OneDrive - Personal"]) {
      push(name, path.join(profile, name), "onedrive");
    }
    try {
      for (const dir of fs.readdirSync(profile, { withFileTypes: true })) {
        if (dir.isDirectory() && dir.name.startsWith("OneDrive - ")) {
          push(dir.name, path.join(profile, dir.name), "onedrive");
        }
      }
    } catch {}

    const [registryItems, drives] = await Promise.all([
      readOneDriveFromRegistry(),
      detectNetworkDrives(),
    ]);
    for (const item of registryItems) {
      if (item?.folder) push(`OneDrive - ${item.name || "Business"}`, item.folder, "onedrive");
    }
    for (const drive of drives) {
      if (drive?.root) {
        const letter = String(drive.root).replace(/\\+$/, "");
        push(`${drive.label || "网络驱动器"} (${letter})`, drive.root, "network");
      }
    }
    return finalizeDetected(candidates);
  }

  function scheduleBackgroundDetect(force = false) {
    if (detectPromise) return detectPromise;
    if (!force && cachedDetected && Date.now() - cachedAt < DETECT_TTL_MS) {
      return Promise.resolve(cachedDetected);
    }
    detectPromise = buildFullDetected()
      .then((entries) => {
        cachedDetected = entries;
        cachedAt = Date.now();
        return entries;
      })
      .catch(() => cachedDetected || buildFastDetected())
      .finally(() => {
        detectPromise = null;
      });
    return detectPromise;
  }

  function detectedEntries() {
    if (cachedDetected) return cachedDetected;
    cachedDetected = buildFastDetected();
    cachedAt = Date.now();
    // 后台补全注册表 OneDrive / 网络盘，不阻塞本次 IPC
    void scheduleBackgroundDetect(true);
    return cachedDetected;
  }

  function list() {
    return [...detectedEntries(), ...bookmarkModel.entries(bookmarks.load())];
  }

  function legacyValues(input) {
    const state = bookmarks.load();
    const kind = /^https?:\/\//i.test(input.path || "") ? 'web' : 'folder';
    return { ...input, typeId: input.typeId || state.types.find(type => !type.deletedAt && type.builtin && type.kind === kind).id };
  }

  function add(input) {
    bookmarks.change({ action: 'save-bookmark', values: legacyValues(input) });
    return list();
  }

  function update(id, input) {
    bookmarks.change({ action: 'save-bookmark', id, values: input.path === undefined ? input : legacyValues(input) });
    return list();
  }

  function remove(id) {
    bookmarks.change({ action: 'delete', id });
    return list();
  }

  function togglePin(id) {
    bookmarks.change({ action: 'pin', id });
    return list();
  }

  async function open(id) {
    const entry = list().find(item => item.id === id);
    if (!entry) throw new Error("书签不存在或已归档");
    if (!entry.path) throw new Error("这个书签尚未关联本机路径，请编辑书签并选择此设备上的文件或文件夹");
    if (/^https?:\/\//i.test(entry.path)) await electronShell.openExternal(entry.path);
    else {
      const error = await electronShell.openPath(entry.path);
      if (error) throw new Error(error);
    }
    if (!entry.detected && bookmarks.load().bookmarks.some(item => item.id === id && !item.deletedAt)) {
      bookmarks.change({ action: 'visit', id });
    }
    return list();
  }

  function loadBookmarks() {
    return { ...bookmarks.load(), detected: detectedEntries() };
  }

  function changeBookmarks(command) {
    bookmarks.change(command);
    return loadBookmarks();
  }

  function undoBookmarks(revision) {
    bookmarks.undo(revision);
    return loadBookmarks();
  }

  async function refresh() {
    cachedDetected = null;
    cachedAt = 0;
    cachedDetected = await scheduleBackgroundDetect(true);
    cachedAt = Date.now();
    return list();
  }

  // 启动后稍后后台探测，避免抢启动路径
  setTimeout(() => {
    void scheduleBackgroundDetect(true);
  }, 1500).unref?.();

  return { list, add, update, remove, togglePin, open, refresh, loadBookmarks, changeBookmarks, undoBookmarks, bookmarksStore: bookmarks };
}

module.exports = { createQuickAccessService };
