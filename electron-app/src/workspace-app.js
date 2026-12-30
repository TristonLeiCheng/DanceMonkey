(() => {
  if (!location.hash.startsWith("#workspace")) return;

  const root = document.getElementById("root");
  const isElectron = Boolean(window.lumen?.workspace);
  const api = window.lumen || createBrowserApi();
  const SECTIONS = [
    ["ai", "AI"],
    ["personas", "人物分身"],
    ["notes", "笔记"],
    ["tasks", "Zen Task"],
    ["projects", "项目"],
    ["links", "书签"],
    ["sync", "文件同步"],
    ["reminders", "定时提醒"],
    ["settings", "设置"],
  ];
  // Icons for the left navigation rail (24×24, stroked).
  const SECTION_ICONS = {
    ai: '<path d="M12 3.5 13.9 8.6 19 10.5l-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9Z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8Z"/>',
    personas: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="16.5" cy="9" r="2.6"/><path d="M15.5 14.6c2.6-.2 4.5 1.4 5 4.4"/>',
    notes: '<path d="M6 3.5h9.5L19 7v13.5H6Z"/><path d="M15 3.5V7.5h4M9 11h7M9 14.5h7M9 18h4"/>',
    tasks: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="m8.5 12.2 2.4 2.4 4.8-5.1"/>',
    projects: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.2 4.5v15M14.8 4.5v15"/><path d="M5.8 8.5h1.4M11.3 8.5h1.4M11.3 11.5h1.4M16.8 8.5h1.4"/>',
    links: '<path d="M7 3.5h10a1 1 0 0 1 1 1v16l-6-4-6 4v-16a1 1 0 0 1 1-1Z"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 13a8 8 0 0 0 14.3 4.6L20 15.5"/><path d="M4 4v4.5h4.5M20 20v-4.5h-4.5"/>',
    reminders: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2H5Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  };
  function railButton([id, label]) {
    return `<button class="ws-nav-btn ws-rail-btn ${section === id ? "active" : ""}" data-action="section" data-value="${id}" aria-label="${label}" ${section === id ? 'aria-current="page"' : ""} data-tip="${label}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SECTION_ICONS[id]}</svg></button>`;
  }
  const appearance = window.DMWorkspaceAppearance.create({ root });

  function sectionFromHash() {
    const part = location.hash.replace(/^#workspace\/?/, "").split("/")[0];
    return ["ai", "personas", "notes", "tasks", "projects", "links", "sync", "reminders", "settings"].includes(part)
      ? part
      : "notes";
  }

  let tree = [];
  let vaultRoot = "";
  let activePath = null;
  let homeQuery = "";
  let homeSort = "updatedAt";
  let noteNavigation = 0;
  let selectedPath = "";
  let content = "";
  let savedContent = "";
  let vaults = [];
  let vaultSwitching = false;
  let expanded = new Set();
  const treeScrollByVault = new Map();
  let expandedRestored = false;
  let viewMode = localStorage.getItem("lumen-workspace-view") || "live";
  let editorWidth = Number(localStorage.getItem("lumen-workspace-editor-width")) || 50;
  let sidebarWidth = window.DMTreeState.restoreWidth(localStorage);
  let appVersion = "";
  let maximized = false;
  let saveTimer = null;
  let saveInFlight = Promise.resolve();
  let syncPaused = false;
  let syncDraftBlocked = false;
  let syncEditorPosition = null;
  let dialog = null;
  let paletteOpen = false;
  let paletteQuery = "";
  let section = sectionFromHash();
  let modulesReady = false;
  let modulesInstance = null;
  let pendingProject = null;
  api.onWorkspaceProject?.(async id => {
    if (!modulesReady) { pendingProject = id; return; }
    await setSection("projects");
    await modulesInstance.openProject(id);
  });

  const updateUI = window.DMAppUpdateUI.create(api, { esc, beforeApply: async () => {
    await saveActive();
    // Flush a final snapshot if typing continued while the previous save was pending.
    await saveActive();
  } });

  function createBrowserApi() {
    const key = "lumen-browser-vault";
    const zenKey = "lumen-browser-zentask";
    const linkKey = "lumen-browser-links";
    let entries;
    try {
      entries = JSON.parse(localStorage.getItem(key) || "null");
    } catch {
      entries = null;
    }
    if (!Array.isArray(entries)) {
      entries = [
        { type: "folder", path: "项目" },
        {
          type: "file",
          path: "欢迎使用 DM.md",
          content:
            "# 欢迎使用 DM\n\n这里是你的完整 Markdown 知识库。\n\n## 开始使用\n\n- 在左侧创建文件夹或笔记\n- 拖动分栏调整编辑与预览宽度\n- 使用 `Ctrl+S` 保存当前笔记\n- 使用 `Ctrl+P` 快速查找文件\n\n> 所有内容都以真实 `.md` 文件保存在本地。",
          updatedAt: Date.now(),
        },
        {
          type: "file",
          path: "项目/产品构想.md",
          content: "# 产品构想\n\n## 目标\n\n在这里开始记录你的想法。",
          updatedAt: Date.now(),
        },
      ];
    }
    for (const entry of entries) if (entry.type === "file" && !entry.createdAt) entry.createdAt = entry.updatedAt || Date.now();
    const save = () => localStorage.setItem(key, JSON.stringify(entries));

    function loadZen() {
      try {
        return JSON.parse(localStorage.getItem(zenKey) || "null") || {
          tasks: [
            {
              Id: "demo1",
              ProjectId: "p1",
              Project: "产品升级",
              Title: "整理本周工作重点",
              Impact: 5,
              Urgency: 4,
              RaciRole: "Responsible",
              EnergyLevel: "Medium",
              WorkflowStatus: "Todo",
              DueDate: window.DMZenModel.localDate(),
              Notes: "浏览器预览数据，桌面模式会读写 NoteVault。",
              Tags: "focus",
            },
          ],
          projects: [
            {
              Id: "p1",
              Name: "产品升级",
              Owner: "",
              Progress: 20,
              Priority: "High",
              Status: "On Track",
              Category: "New Initiatives",
              Description: "示例项目",
            },
          ],
        };
      } catch {
        return { tasks: [], projects: [] };
      }
    }

    function saveZen(state) {
      localStorage.setItem(zenKey, JSON.stringify(state));
      return state;
    }

    function loadLinks() {
      try {
        return (
          JSON.parse(localStorage.getItem(linkKey) || "null") || [
            {
              id: "custom-0",
              name: "DM 官网示例",
              path: "https://example.com",
              category: "web",
              description: "浏览器预览入口",
              group: "",
              clickCount: 0,
              lastClicked: null,
              pinned: true,
              detected: false,
            },
          ]
        );
      } catch {
        return [];
      }
    }

    // Browser preview only: the desktop app builds HTML notes in the main process.
    function previewHtmlNote(title, body) {
      return `<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="dm-note" content="html/1">\n<title>${esc(title)}</title>\n</head>\n<body>\n<article class="dm-note">\n${body}\n</article>\n</body>\n</html>\n`;
    }

    function cleanName(name, type) {
      let value = String(name || "").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "-");
      if (!value) value = type === "folder" ? "新建文件夹" : "未命名笔记";
      return value;
    }

    function unique(parent, name, type, format = "md") {
      const safe = cleanName(name, type);
      const dot = type === "file" ? window.DMNoteFormats.stripExtension(safe) || "未命名笔记" : safe;
      const ext = type === "file" ? window.DMNoteFormats.FORMATS[window.DMNoteFormats.normalizeFormat(format)].extension : "";
      let candidate = [parent, `${dot}${ext}`].filter(Boolean).join("/");
      let index = 2;
      while (entries.some((item) => item.path === candidate)) {
        candidate = [parent, `${dot} ${index}${ext}`].filter(Boolean).join("/");
        index += 1;
      }
      return candidate;
    }

    function buildTree() {
      const nodes = new Map();
      const roots = [];
      [...entries]
        .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"))
        .forEach((entry) => {
          const node = {
            type: entry.type,
            path: entry.path,
            name: entry.path.split("/").pop(),
            updatedAt: entry.updatedAt,
            createdAt: entry.createdAt || entry.updatedAt,
            size: new TextEncoder().encode(entry.content || "").length,
            title: entry.title,
            appearance: entry.appearance,
            children: [],
          };
          nodes.set(entry.path, node);
          const parent = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
          if (parent && nodes.has(parent)) nodes.get(parent).children.push(node);
          else roots.push(node);
        });
      const sort = (items) => {
        items.sort((a, b) => {
          if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
          return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
        });
        items.forEach((node) => sort(node.children));
      };
      sort(roots);
      return roots;
    }

    const aiKey = "lumen-browser-ai-messages";
    let browserAiMessages = [];
    try {
      browserAiMessages = JSON.parse(localStorage.getItem(aiKey) || "[]");
    } catch {
      browserAiMessages = [];
    }

    return {
      platform: navigator.platform.toLowerCase().includes("mac") ? "darwin" : "win32",
      getState: async () => ({ aiMessages: browserAiMessages }),
      setState: async (partial) => {
        if (Array.isArray(partial?.aiMessages)) {
          browserAiMessages = partial.aiMessages;
          localStorage.setItem(aiKey, JSON.stringify(browserAiMessages));
        }
        return { aiMessages: browserAiMessages };
      },
      ai: {
        getSettings: async () => ({
          apiEndpoint: "",
          apiKey: "",
          model: "gpt-3.5-turbo",
          modelProfiles: [],
          promptSnippets: [],
          globalChatSystemPrompt: "",
        }),
        saveSettings: async (settings) => settings,
        chat: async () => ({
          success: false,
          error: "浏览器预览不连接 AI，请使用桌面模式。",
        }),
        cancel: async () => false,
        onChunk: () => () => {},
      },
      screenshot: {
        quick: async () => ({ success: false, error: "浏览器预览不支持截屏" }),
        region: async () => ({ success: false, error: "浏览器预览不支持截屏" }),
        onFollowUp: () => () => {},
      },
      settings: {
        get: async () => ({
          globalChatHotkey: "Alt+Q",
          quickScreenshotHotkey: "Ctrl+Shift+S",
          regionScreenshotHotkey: "Ctrl+Shift+R",
          captureTextHotkey: "Ctrl+Shift+Y",
          proxyForceEnabled: false,
          proxyForceMode: "manual",
          proxyPacUrl: "",
          proxyServer: "",
          proxyPort: 8080,
          proxyBypass: "",
          proxyRefreshMinutes: 3,
          proxyPacUrlShanghai: "",
          proxyPacUrlBeijing: "",
        }),
        save: async (payload) => ({ success: true, settings: payload }),
        applyProxy: async () => ({ success: false, error: "浏览器预览无法写入系统代理" }),
      },
      workspace: {
        inspect: async (path, text) => {
          const files = entries.filter(item => item.type === 'file' && (item.path === path || window.DMNotesHome.isPersonal(item))).map(item => ({ ...item, content: item.path === path ? text : item.content }));
          const file = entries.find(item => item.path === path);
          if (!file) throw new Error('笔记已不存在');
          const mentions = window.DMNoteDetails.model.unlinkedMentions(files, path);
          return { path, root: '浏览器预览/LumenVault', ...file, ...window.DMNoteDetails.model.buildRelations(files, path),
            mentions: { items: mentions.items, total: mentions.total }, omitted: 0, unreadable: 0 };
        },
        linkMention: async (source, target) => {
          const model = window.DMNoteDetails.model;
          const file = entries.find(item => item.path === source);
          const files = entries.filter(item => item.type === 'file').map(item => ({ ...item }));
          const mention = model.findMentions(file?.content || '', model.mentionTerms(model.parseNote(files.find(item => item.path === target))))[0];
          if (!mention) throw new Error('这篇笔记中已没有未链接的提及，请刷新后重试。');
          const link = model.wikiLinkFor(files, source, target, mention.text);
          file.content = file.content.slice(0, mention.start) + link + file.content.slice(mention.end);
          file.updatedAt = Date.now();
          return { path: source, link };
        },
        list: async () => ({ root: "浏览器预览/LumenVault", tree: buildTree() }),
        read: async (path) => entries.find((item) => item.path === path)?.content || "",
        write: async (path, value) => {
          const file = entries.find((item) => item.path === path);
          file.content = value;
          file.updatedAt = Date.now();
          save();
          return { path, updatedAt: file.updatedAt };
        },
        createFile: async (parent, name, format = "md") => {
          const path = unique(parent, name, "file", format);
          const title = window.DMNoteFormats.stripExtension(path.split("/").pop());
          entries.push({
            type: "file",
            path,
            content: window.DMNoteFormats.isHtmlNote(path) ? previewHtmlNote(title, `<h1>${esc(title)}</h1><p></p>`) : `# ${title}\n\n`,
            updatedAt: Date.now(),
            createdAt: Date.now(),
          });
          save();
          return path;
        },
        createNote: async ({ type, title, format = "md" }) => {
          const kind = window.DMNotesHome.kind(type);
          const resolvedTitle = String(title || "").trim() || (type === "daily" ? window.DMNotesHome.localDay() : `未命名${kind.label}`);
          if (!entries.some(entry => entry.path === kind.folder)) entries.push({ type: "folder", path: kind.folder });
          const path = unique(kind.folder, resolvedTitle, "file", format);
          const markdown = window.DMNotesHome.compose(type, resolvedTitle, crypto.randomUUID());
          const content = format === "html"
            ? previewHtmlNote(resolvedTitle, window.DOMPurify.sanitize(window.marked.parse(markdown.replace(/^---\n[\s\S]*?\n---\n/, ""), { gfm: true })))
            : markdown;
          entries.push({ type: "file", path, title: resolvedTitle, content, createdAt: Date.now(), updatedAt: Date.now() });
          save();
          return { path };
        },
        createFolder: async (parent, name) => {
          const path = unique(parent, name, "folder");
          entries.push({ type: "folder", path });
          save();
          return path;
        },
        setAppearance: async (path, value) => {
          const entry = entries.find(item => item.path === path);
          if (!entry) throw new Error("笔记或文件夹已不存在，请刷新后重试");
          entry.appearance = window.DMNoteAppearance.normalize(value);
          save();
          return entry.appearance;
        },
        rename: async (oldPath, name) => {
          const item = entries.find((entry) => entry.path === oldPath);
          const parent = typeof name === 'object' ? name.parent : oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
          name = typeof name === 'object' ? name.name : name;
          if (item.type === 'folder' && (parent === oldPath || parent.startsWith(oldPath + '/'))) throw new Error('不能把文件夹移入自身或子文件夹');
          if (parent === (oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : '') && name === item.name) return oldPath;
          const newPath = unique(parent, name, item.type, window.DMNoteFormats.formatOf(oldPath) || "md");
          entries.forEach((entry) => {
            if (entry.path === oldPath || entry.path.startsWith(`${oldPath}/`)) {
              entry.path = `${newPath}${entry.path.slice(oldPath.length)}`;
            }
          });
          save();
          const zen = loadZen();
          zen.projects = window.DMZenModel.renameNoteLinks(zen.projects, oldPath, newPath);
          zen.tasks = window.DMZenModel.renameTaskSources(zen.tasks, oldPath, newPath);
          saveZen(zen);
          return newPath;
        },
        remove: async (path) => {
          entries = entries.filter((entry) => entry.path !== path && !entry.path.startsWith(`${path}/`));
          save();
          return true;
        },
      },
      zenTask: window.DMZenModel.previewApi(loadZen, saveZen),
      ...window.DMBookmarks.browserApi(localStorage, loadLinks),
      folderSync: {
        list: async () => {
          try {
            return JSON.parse(localStorage.getItem("lumen-browser-sync") || "[]");
          } catch {
            return [];
          }
        },
        save: async (profile) => {
          let profiles = [];
          try {
            profiles = JSON.parse(localStorage.getItem("lumen-browser-sync") || "[]");
          } catch {
            profiles = [];
          }
          const next = {
            ...profile,
            id: profile.id || `sync-${Date.now().toString(36)}`,
          };
          const index = profiles.findIndex((item) => item.id === next.id);
          if (index >= 0) profiles[index] = next;
          else profiles.push(next);
          localStorage.setItem("lumen-browser-sync", JSON.stringify(profiles));
          return profiles;
        },
        remove: async (id) => {
          const profiles = JSON.parse(localStorage.getItem("lumen-browser-sync") || "[]").filter(
            (item) => item.id !== id,
          );
          localStorage.setItem("lumen-browser-sync", JSON.stringify(profiles));
          return profiles;
        },
        preview: async () => ({
          summary: "浏览器预览不执行真实同步",
          items: [],
          copyToSlaveCount: 0,
          copyToMasterCount: 0,
          deleteFromSlaveCount: 0,
          conflictCount: 0,
          totalBytes: 0,
        }),
        run: async () => ({ success: false, error: "浏览器预览不执行真实同步", profiles: [] }),
        cancel: async () => true,
        log: async () => "",
        openLog: async () => true,
        browse: async () => null,
        createFromLink: async (linkPath, linkName) => {
          const profile = {
            id: `sync-${Date.now().toString(36)}`,
            name: linkName || "同步任务",
            masterPath: linkPath,
            slavePath: "",
            mode: "masterToSlave",
            enabled: true,
            deleteExtraFiles: false,
            trashRetentionDays: 30,
            conflictPolicy: "keepConflictCopy",
            autoSyncEnabled: false,
            autoSyncIntervalMinutes: 30,
            excludePatterns: "*.tmp;~$*;.DS_Store;Thumbs.db",
            lastRunAt: null,
            lastStatus: "",
          };
          const profiles = JSON.parse(localStorage.getItem("lumen-browser-sync") || "[]");
          profiles.push(profile);
          localStorage.setItem("lumen-browser-sync", JSON.stringify(profiles));
          return { profiles, profile };
        },
      },
      getAppVersion: async () => "",
      window: {
        minimize: async () => undefined,
        isMaximized: async () => false,
        toggleMaximize: async () => false,
        onMaximized: () => () => {},
        close: async () => {
          location.hash = "";
          location.reload();
        },
      },
    };
  }

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function attr(value) {
    return esc(value).replaceAll('"', "&quot;");
  }

  function flatten(nodes, type = null) {
    const result = [];
    for (const node of nodes) {
      if (!type || node.type === type) result.push(node);
      if (node.children) result.push(...flatten(node.children, type));
    }
    return result;
  }

  function parentPath(path) {
    return path?.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  }

  function selectedFolder() {
    if (!selectedPath) return "";
    const selected = flatten(tree).find((node) => node.path === selectedPath);
    return selected?.type === "folder" ? selected.path : parentPath(selectedPath);
  }

  function persistExpanded() {
    window.DMTreeState.saveForVault(localStorage, vaultRoot, expanded);
  }

  function restoreExpanded() {
    expanded = window.DMTreeState.restoreForVault(localStorage, vaultRoot, tree);
    expandedRestored = true;
    persistExpanded();
  }

  function reconcileExpanded() {
    if (!expandedRestored) return restoreExpanded();
    expanded = window.DMTreeState.restore(tree, [...expanded]);
    persistExpanded();
  }

  function toggleFolder(path) {
    if (expanded.has(path)) expanded.delete(path);
    else expanded.add(path);
    persistExpanded();
  }

  function expandAncestors(path) {
    let parent = parentPath(path);
    while (parent) {
      expanded.add(parent);
      parent = parentPath(parent);
    }
    persistExpanded();
  }

  function renderMarkdown(value) {
    const source = String(value || "");
    const parts = window.DMNoteDetails.model.splitMetadata(source);
    let frontmatter = false;
    if (parts.exists) { try { window.DMNoteDetails.model.validateMetadata(parts.yaml); frontmatter = true; } catch {} }
    const body = frontmatter ? parts.body : source;
    const header = frontmatter ? `<details class="ws-note-metadata"><summary>笔记元数据</summary><pre>${esc(parts.yaml)}</pre></details>` : "";
    if (!window.marked || !window.DOMPurify) return `${header}<pre>${esc(body)}</pre>`;
    return header + window.DOMPurify.sanitize(
      window.marked.parse(body, { gfm: true, breaks: false }),
      { USE_PROFILES: { html: true } },
    );
  }

  function treeIcon(name) {
    const paths = {
      chevron: '<path d="m9 5 7 7-7 7"/>',
      folder: '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z"/>',
      file: '<path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5M8 13h8M8 17h5"/>',
      newFile: '<path d="M13 3H5v18h14V9M13 3v6h6M17 2v6M14 5h6"/>',
      newFolder: '<path d="M21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5l2 3h3M19 4v6M16 7h6"/>',
      refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1"/>',
      edit: '<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-4-4L5 15l-1 5Z"/>',
      palette: '<path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7c-.8-.5-.5-1.8.5-1.8H17a4 4 0 0 0 4-4A9 9 0 0 0 12 3Z"/><path d="M7 10h.01M10 6.5h.01M15 7h.01M17.5 11h.01"/>',
      trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
      vault: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 13h8"/>',
      more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    };
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.folder}</svg>`;
  }

  // HTML block notes and Markdown notes are told apart by icon, not extension.
  function noteTypeLabel(path) { return window.DMNoteFormats.isHtmlNote(path) ? "HTML 块编辑笔记" : "Markdown 笔记"; }
  function noteTypeIcon(path) {
    const html = window.DMNoteFormats.isHtmlNote(path);
    const body = html
      ? '<path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5"/><rect x="8" y="11" width="3.4" height="3.4" rx=".6"/><rect x="12.6" y="11" width="3.4" height="3.4" rx=".6"/><path d="M8 17.6h8"/>'
      : '<path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5"/><path d="M8 17v-5l2 2.4 2-2.4v5M15.5 12v5M14 15.5l1.5 1.5 1.5-1.5"/>';
    return `<svg class="note-type-icon ${html ? "is-html" : "is-md"}" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${noteTypeLabel(path)}">${body}</svg>`;
  }

  function renderTreeNodes(nodes, depth = 0) {
    return nodes
      .map((node) => {
        const open = expanded.has(node.path);
        const appearance = window.DMNoteAppearance.get(node);
        const row = `<div class="tree-row ${node.path === selectedPath ? "active" : ""} ${node.path === activePath ? "current-note" : ""}"
          data-type="${node.type}" data-path="${attr(node.path)}" style="padding-left:${5 + depth * 16}px;${window.DMNoteAppearance.style(node)}">
          ${node.type === "folder"
            ? `<button class="tree-expander ${open ? "expanded" : "collapsed"}" data-action="tree-toggle" aria-label="${open ? "折叠" : "展开"}文件夹 ${attr(node.name)}" aria-expanded="${open}" title="${open ? "折叠文件夹" : "展开文件夹"}">${treeIcon("chevron")}</button>`
            : '<span class="tree-expander-placeholder" aria-hidden="true"></span>'}
          <button class="tree-icon" data-action="appearance" title="${node.type === "file" ? `${noteTypeLabel(node.path)} · ` : ""}设置颜色和表情" aria-label="设置 ${attr(node.name)} 的颜色和表情" ${node.type === "file" ? `data-format="${window.DMNoteFormats.formatOf(node.path) || "md"}"` : ""} ${appearance.emoji ? "data-emoji" : ""}>${appearance.emoji ? esc(appearance.emoji) : node.type === "file" ? noteTypeIcon(node.path) : treeIcon(node.type)}</button>
          <button class="tree-name" data-action="tree-open" title="${attr(node.path)}">${esc(node.type === "file" ? window.DMNoteFormats.stripExtension(node.name) : node.name)}<span class="visually-hidden">（${node.type === "file" ? noteTypeLabel(node.path) : "文件夹"}）</span></button>
          <span class="tree-actions">
            ${node.type === "folder" ? `<button class="tree-action" data-action="tree-new-file" title="在此文件夹新建笔记" aria-label="在 ${attr(node.name)} 中新建笔记">${treeIcon("newFile")}</button>
            <button class="tree-action" data-action="tree-new-folder" title="在此文件夹新建子文件夹" aria-label="在 ${attr(node.name)} 中新建子文件夹">${treeIcon("newFolder")}</button>` : ""}
            <button class="tree-action" data-action="tree-more" title="更多" aria-label="${attr(node.name)} 的更多操作" aria-haspopup="menu" aria-expanded="false">${treeIcon("more")}</button>
          </span>
        </div>`;
        const children =
          node.type === "folder" && open ? renderTreeNodes(node.children || [], depth + 1) : "";
        return row + children;
      })
      .join("");
  }

  let markdownEditor, noteImageTransfer, noteDetails, htmlEditor, htmlBinding = 0;
  const isHtmlActive = () => Boolean(activePath && window.DMNoteFormats.isHtmlNote(activePath));
  function renderShell() {
    if (noteImageTransfer?.busy) { void noteImageTransfer.flush().then(renderShell); return; }
    if (htmlEditor?.busy) { void htmlEditor.flush().then(renderShell); return; }
    const previousTree = root.querySelector('.ws-tree');
    if (previousTree) treeScrollByVault.set(previousTree.dataset.vaultRoot, { top: previousTree.scrollTop, left: previousTree.scrollLeft });
    noteImageTransfer?.destroy(); noteImageTransfer = null;
    noteDetails?.destroy(); noteDetails = null;
    markdownEditor?.text(); markdownEditor?.destroy(); markdownEditor = null;
    htmlBinding++; htmlEditor?.destroy(); htmlEditor = null;
    root.className = `workspace-root ${maximized ? "maximized" : ""}`;
    appearance.apply();
    root.style.setProperty("--editor-width", `${editorWidth}%`);
    root.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
    const isNotes = section === "notes";
    const title =
      section === "reminders" ? "定时提醒" :
      section === "ai"
        ? "AI 问答"
        : section === "personas"
          ? "人物分身"
        : section === "tasks"
          ? "Zen Task"
          : section === "projects"
            ? "项目管理"
            : section === "links"
              ? "书签"
              : section === "sync"
                ? "文件同步"
                : section === "settings"
                ? "软件设置"
                : activePath || "笔记主页";
    modulesInstance?.disposePreviews?.();
    root.innerHTML = `<main class="workspace-frame">
      <nav class="ws-rail" aria-label="功能导航">
        <div class="ws-rail-mark" aria-hidden="true">DM</div>
        <div class="ws-rail-items">${SECTIONS.filter(([id]) => id !== "settings").map(railButton).join("")}</div>
        <div class="ws-rail-bottom">${railButton(SECTIONS.find(([id]) => id === "settings"))}</div>
      </nav>
      <div class="ws-frame-main">
      <header class="ws-titlebar">
        <div class="ws-brand">DanceMonkey<span>${appVersion ? `v${esc(appVersion)}` : ""}</span></div>
        <div class="ws-current-path">${esc(title)}</div>
        <div class="ws-title-actions">
          <span data-quick-sync-slot>${modulesInstance?.renderQuickSync?.() || ''}</span>
          <button class="ws-header-icon" data-action="appearance-settings" title="外观设置" aria-label="外观设置"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--ws-bg)"/><circle cx="15" cy="17" r="3" fill="var(--ws-bg)"/></svg></button>
        </div>
        <div data-app-update-slot="title" class="ws-update-slot">${updateUI.renderButton()}</div>
        <div class="ws-window-actions">
          ${isElectron ? '<button class="ws-quit-btn" data-action="quit-app" title="完全退出软件" aria-label="退出软件">退出</button>' : ""}
          <button class="ws-window-btn" data-action="minimize" title="最小化">−</button>
          <button class="ws-window-btn" data-action="maximize" title="最大化">□</button>
          <button class="ws-window-btn close" data-action="close-window" title="关闭窗口（程序继续运行）">×</button>
        </div>
      </header>
      <div class="ws-body">
        ${
          isNotes
            ? `<aside class="ws-sidebar">
          <button class="ws-home-button ${activePath ? "" : "active"}" data-action="notes-home" aria-current="${activePath ? "false" : "page"}">${treeIcon("vault")} 笔记主页</button>
          <div class="ws-sidebar-head">
            <strong>文件</strong>
            ${api.note ? `<button class="ws-tool" data-action="open-local-md" title="打开本机 MD 文件" aria-label="打开本机 MD 文件"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8V5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v2M3 8h7l3 3h8l-3 9H5L3 8Z"/></svg></button>` : ''}
            <button class="ws-tool" data-action="new-file" title="在所选位置新建笔记" aria-label="新建笔记">${treeIcon("newFile")}</button>
            <button class="ws-tool" data-action="new-folder" title="在所选位置新建文件夹" aria-label="新建文件夹">${treeIcon("newFolder")}</button>
            <button class="ws-tool" data-action="refresh" title="刷新目录树" aria-label="刷新目录树">${treeIcon("refresh")}</button>
          </div>
          <div class="ws-tree" data-vault-root="${attr(vaultRoot)}" aria-label="笔记文件目录">
            <div class="tree-root-row ${selectedPath === "" ? "active" : ""}">
              <button class="tree-root-name" data-action="select-root" title="选择根目录，新内容将创建在这里">${treeIcon("vault")}<span>根目录</span></button>
              <button class="tree-action" data-action="new-root-file" title="在根目录新建笔记" aria-label="在根目录新建笔记">${treeIcon("newFile")}</button>
              <button class="tree-action" data-action="new-root-folder" title="在根目录新建文件夹" aria-label="在根目录新建文件夹">${treeIcon("newFolder")}</button>
            </div>
            <div data-tree-nodes>${renderTreeNodes(tree)}</div>
            ${tree.length ? "" : '<div class="ws-tree-empty">笔记库还是空的<br>点击上方图标新建笔记或文件夹</div>'}
          </div>
          <details class="ws-vault-options">
            <summary aria-label="笔记选项：切换笔记库、模板与知识库设置" title="切换笔记库、模板与知识库设置"><span>${esc(vaults.find(vault => vault.root === vaultRoot)?.name || vaultRoot.split(/[\\/]/).pop() || "笔记选项")}</span><span class="ws-vault-options-more" aria-hidden="true">···</span></summary>
            <div class="ws-vault-options-panel">
          <div class="ws-vault-bar">
            <span class="ws-vault-icon">${treeIcon("vault")}</span>
            <label class="ws-vault-label"><span>笔记库</span>
              <select class="ws-vault-select" aria-label="切换笔记库" title="${attr(vaultRoot)}" ${vaultSwitching || !api.vaults ? "disabled" : ""}>
                ${(vaults.length ? vaults : [{ root: vaultRoot, name: vaultRoot.split(/[\\/]/).pop() || "本地笔记库" }]).map((vault) => `<option value="${attr(vault.root)}" title="${attr(vault.root)}" ${vault.root === vaultRoot ? "selected" : ""}>${esc(vault.name)}${vaults.filter((item) => item.name === vault.name).length > 1 ? ` — ${esc(vault.root)}` : ""}</option>`).join("")}
                ${api.vaults ? '<option value="__open-vault__">打开其他笔记库…</option>' : ""}
              </select>
            </label>
            <button class="ws-tool" data-action="open-vault" title="打开或新建笔记库" aria-label="打开或新建笔记库" ${vaultSwitching || !api.vaults ? "disabled" : ""}>${treeIcon("newFolder")}</button>
          </div>
          ${api.pkb ? `<div class="ws-vault-tools" aria-label="个人知识库工具">
            <button class="ws-mode" data-action="pkb-setup" title="预览并建立标准目录，不移动旧笔记">PKB 设置</button>
            <button class="ws-mode" data-action="pkb-note" title="从模板创建笔记、日记、会议或人物档案">模板</button>
            <button class="ws-mode" data-action="pkb-search" title="搜索笔记正文">全文搜索</button>
          </div>` : ""}
          ${api.workspace.unusedImages || api.workspace.inbox ? `<div class="ws-vault-tools">${api.workspace.inbox ? `<button class="ws-mode" data-action="inbox-triage" title="让 AI 为收件箱中的笔记建议归档位置、标题、链接和任务，确认后执行">整理收件箱</button>` : ""}${api.workspace.unusedImages ? `<button class="ws-mode" data-action="clean-images" title="找出没有任何笔记使用的图片，确认后移到废纸篓">清理未使用的图片</button>` : ""}</div>` : ""}
          <div class="ws-vault-path" title="${attr(vaultRoot)}">${esc(vaultRoot)}</div>
            </div>
          </details>
        </aside>
        <div class="ws-resizer" role="separator" aria-label="调整文件树宽度" aria-orientation="vertical" aria-valuemin="160" aria-valuemax="420" aria-valuenow="${sidebarWidth}" tabindex="0"></div>
        <section class="ws-main">
          ${
            activePath && isHtmlActive()
              ? `<div class="ws-docbar" style="${appearanceStyle(activePath)}">
                  <button class="ws-note-appearance-button" data-action="note-appearance" title="设置颜色和表情" aria-label="设置当前笔记的颜色和表情" style="${appearanceStyle(activePath)}">${esc(window.DMNoteAppearance.get(flatten(tree).find(node => node.path === activePath)).emoji) || treeIcon('file')}</button>
                  <div class="ws-doc-name" style="${appearanceStyle(activePath)}" title="${attr(activePath)}">${esc(window.DMNoteFormats.stripExtension(activePath.split("/").pop()))}</div>
                  <span class="ws-save-state">${content === savedContent ? "已保存" : "待保存"}</span>
                  <span class="hx-format-badge" title="HTML 笔记使用块编辑器">HTML 块编辑</span>
                  ${api.note?.export ? `<details class="hx-export-menu"><summary class="ws-mode" title="导出后可直接发给他人">导出</summary><div role="menu"><button type="button" role="menuitem" data-action="html-export" data-format="html">独立 HTML<small>图片内嵌，可直接发送</small></button><button type="button" role="menuitem" data-action="html-export" data-format="pdf">PDF<small>A4，适合打印和分享</small></button></div></details>` : ""}
                  <button class="ws-mode" data-action="note-to-tasks" title="选中内容生成候选任务；未选中时读取整篇笔记">生成项目任务</button>
                  <button class="ws-mode" data-action="popout-note">弹出窗口 ↗</button>
                </div>
                <div class="hx-external" role="status" hidden><span>这个 HTML 文件不是 DM 创建的笔记，当前为只读预览，已隐藏脚本和样式。转换后会按 DM 笔记格式保存，原有脚本、样式和布局不会保留。</span><button type="button" data-action="html-convert">转换为可编辑笔记</button></div>
                <div class="note-workarea"><div class="ws-editor-area view-html" style="${appearanceStyle(activePath)}"><div class="ws-html-editor"><div class="module-empty">正在加载 HTML 编辑器…</div></div></div>${window.DMNoteDetails.markup()}</div>`
              : activePath
              ? `<div class="ws-docbar" style="${appearanceStyle(activePath)}">
                  <button class="ws-note-appearance-button" data-action="note-appearance" title="设置颜色和表情" aria-label="设置当前笔记的颜色和表情" style="${appearanceStyle(activePath)}">${esc(window.DMNoteAppearance.get(flatten(tree).find(node => node.path === activePath)).emoji) || treeIcon('file')}</button>
                  <div class="ws-doc-name" style="${appearanceStyle(activePath)}" title="${attr(activePath)}">${esc(window.DMNoteFormats.stripExtension(activePath.split("/").pop()))}</div>
                  <span class="ws-save-state">${content === savedContent ? "已保存" : "待保存"}</span>
                  <button class="ws-mode" data-action="note-to-tasks" title="选中文字生成候选任务；未选中时读取整篇笔记">生成项目任务</button>
                  <button class="ws-mode" data-action="popout-note">弹出窗口 ↗</button>
                  <div class="ws-mode-group">
                    <button class="ws-mode ${viewMode === "live" ? "active" : ""}" data-action="view" data-value="live">实时预览</button>
                    <button class="ws-mode ${viewMode === "edit" ? "active" : ""}" data-action="view" data-value="edit">编辑</button>
                    <button class="ws-mode ${viewMode === "split" ? "active" : ""}" data-action="view" data-value="split">分栏</button>
                    <button class="ws-mode ${viewMode === "preview" ? "active" : ""}" data-action="view" data-value="preview">预览</button>
                  </div>
                </div>
                ${window.DMMarkdownTools.toolbar(viewMode === "preview")}
                <div class="note-workarea"><div class="ws-editor-area view-${viewMode}" style="${appearanceStyle(activePath)}">
                  ${viewMode === "live" ? '<div class="note-editor ws-live-editor"></div>' : `<textarea class="ws-editor" spellcheck="false" aria-label="Markdown 编辑器">${esc(content)}</textarea>`}
                  <div class="ws-editor-resizer" role="separator" aria-label="调整编辑与预览宽度" tabindex="0"></div>
                  <article class="ws-preview">${renderMarkdown(content)}</article>
                </div>${window.DMNoteDetails.markup()}</div>`
              : window.DMNotesHome.render({ tree, vaultRoot, query: homeQuery, sort: homeSort, fullText: Boolean(api.pkb), inbox: Boolean(api.workspace.inbox), ask: Boolean(api.vaultQa) })
          }
        </section>`
            : `<section class="ws-main module-main" id="module-root">${
                modulesReady ? modulesInstance.render(section) : '<div class="module-empty">正在加载模块…</div>'
              }</section>`
        }
      </div>
      <footer class="ws-statusbar">
        ${isNotes && activePath ? `<span class="note-file-path" title="${attr(vaultRoot + '/' + activePath)}" aria-label="文档路径">${esc(vaultRoot + '/' + activePath)}</span>` : ""}
        <span>${
          isNotes
            ? (isHtmlActive() ? "HTML 笔记" : "Markdown")
            : section === "ai"
              ? "AI Chat"
              : section === "personas"
                ? "人物分身"
              : section === "tasks"
                ? "Zen Task"
                : section === "projects"
                  ? "Projects"
                  : section === "reminders"
                    ? "Reminders"
                  : section === "sync"
                    ? "Folder Sync"
                    : section === "settings"
                    ? "Settings"
                    : "Bookmarks"
        }</span>
        <span class="ws-count">${
          isNotes
            ? activePath ? `${content.length} 字符` : `${window.DMNotesHome.filesFromTree(tree).length} 篇个人笔记`
            : section === "ai"
              ? "与快捷面板共用对话与配置"
              : section === "personas"
                ? "人物资料与对话独立保存"
              : section === "reminders"
                ? "喝水、久坐与自定义桌面提醒"
              : section === "sync"
                ? "本地 / UNC 文件夹同步"
                : section === "settings"
                ? "快捷键、桌面宠物与应用配置"
                : section === "links" ? "独立书签库 · 可跨设备同步" : "与旧版 NoteVault / config 同步"
        }</span>
        <span>${isElectron ? "本地文件" : "浏览器预览存储"}</span>
        <span class="right">${
          isNotes
            ? "Ctrl+S 保存 · Ctrl+P 查找"
            : section === "ai"
              ? "Enter 发送 · Shift+Enter 换行"
              : "完整工作台"
        }</span>
      </footer>
      </div>
    </main>${!isNotes && modulesReady ? modulesInstance.renderModal() : ""}`;
    bindShell();
    dialog?.remount?.();
    api.workspace.reportActive?.(section === "notes" && activePath ? { root: vaultRoot, path: activePath } : null);
    const currentTree = root.querySelector('.ws-tree');
    const position = treeScrollByVault.get(vaultRoot);
    if (currentTree && position) { currentTree.scrollTop = position.top; currentTree.scrollLeft = position.left; }
    if (!isNotes && modulesReady) {
      modulesInstance.bindSearch(root);
    }
  }

  async function openSettingsTab(tab) {
    modulesInstance?.setSettingsTab(tab);
    if (section !== 'settings') await setSection('settings');
  }

  async function setSection(next, { preserveNote = false } = {}) {
    if (syncPaused || vaultSwitching) return;
    const navigation = ++noteNavigation;
    const origin = vaultRoot;
    await saveActive();
    if (syncPaused || vaultSwitching || navigation !== noteNavigation) return;
    if (next === "notes" && !preserveNote) {
      const result = await api.workspace.list();
      await saveActive();
      if (syncPaused || vaultSwitching || navigation !== noteNavigation || origin !== vaultRoot || content !== savedContent) return;
      applyTree(result);
      activePath = null; selectedPath = ""; content = ""; savedContent = "";
      homeQuery = "";
    }
    if (next !== "settings") modulesInstance?.pauseGitHub?.();
    section = next;
    const hash = next === "notes" ? "#workspace" : `#workspace/${next}`;
    if (location.hash !== hash) history.replaceState(null, "", hash);
    if (next !== "notes" && modulesReady) await modulesInstance.loadAll();
    renderShell();
  }

  async function openNoteTaskDialog() {
    if (htmlEditor && activePath) {
      const selectedText = htmlEditor.selectedText(), whole = htmlEditor.text(), sourcePath = activePath;
      await saveActive();
      const tasksApi = api.projectAi?.extractNoteTasks
        ? { ...api.zenTask, aiExtract: (payload) => api.projectAi.extractNoteTasks(payload), aiCancel: (requestId) => api.projectAi.cancel(requestId) }
        : api.zenTask;
      return window.DMNoteTasks.open({ root, text: selectedText || whole, sourcePath, selected: Boolean(selectedText), api: tasksApi, esc, attr,
        onProjects: async id => { await setSection("projects"); await modulesInstance?.openProject?.(id); } });
    }
    const editor = root.querySelector(".ws-editor");
    if ((!editor && !markdownEditor) || !activePath) return;
    const sel = markdownEditor?.view.state.selection.main;
    const selected = sel ? !sel.empty : editor.selectionStart !== editor.selectionEnd;
    const text = sel ? (selected ? markdownEditor.view.state.sliceDoc(sel.from, sel.to) : content) : (selected ? editor.value.slice(editor.selectionStart, editor.selectionEnd) : editor.value);
    const sourcePath = activePath;
    await saveActive();
    const tasksApi = api.projectAi?.extractNoteTasks
      ? { ...api.zenTask, aiExtract: (payload) => api.projectAi.extractNoteTasks(payload), aiCancel: (requestId) => api.projectAi.cancel(requestId) }
      : api.zenTask;
    return window.DMNoteTasks.open({ root, text, sourcePath, selected, api: tasksApi, esc, attr,
      onProjects: async id => { await setSection("projects"); await modulesInstance?.openProject?.(id); } });
  }

  // Version history API for the details panel; `restore` is editor-specific.
  function historyFor(path, origin, restore) {
    if (!api.noteVersions) return null;
    return { list: () => api.noteVersions.list({ root: origin, path }), read: id => api.noteVersions.read({ root: origin, path, id }),
      snapshot: reason => api.noteVersions.snapshot({ root: origin, path, reason }), restore };
  }

  // HTML notes: the block editor bundle loads lazily, so binding is asynchronous.
  // `htmlBinding` invalidates a pending load when the shell re-renders.
  async function bindHtmlNote(host) {
    const binding = htmlBinding, path = activePath, origin = vaultRoot;
    try { await window.DMLoadHtmlEditor(); }
    catch (error) { if (host.isConnected) host.innerHTML = `<div class="module-empty" role="alert">${esc(error.message)}</div>`; return; }
    if (binding !== htmlBinding || !host.isConnected || activePath !== path || vaultRoot !== origin) return;
    host.innerHTML = "";
    const status = text => { const element = root.querySelector('.ws-save-state'); if (element) element.textContent = text; };
    const writable = () => !syncPaused && !vaultSwitching && !root.dataset.quitting && activePath === path && vaultRoot === origin;
    const scheduleSave = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { void saveActive().catch(error => status(error?.message || "保存失败，请重试")); }, 650);
    };
    let clean = "";
    const loaded = savedContent;
    const editor = window.DMHtmlEditor.create(host, { content, path,
      onChange: () => {
        if (!htmlEditor || htmlEditor !== editor) return;
        const next = editor.fileText();
        // Opening a page never counts as an edit: until the first save, compare with the
        // editor's own serialization of the file it loaded.
        content = next === clean && savedContent === loaded ? savedContent : next;
        noteDetails?.onTextChanged();
        root.querySelector('.ws-count').textContent = `${editor.text().length} 字符`;
        status(content === savedContent ? "已保存" : "待保存");
        if (content !== savedContent) scheduleSave();
      },
      onSave: () => { void saveActive().catch(error => alert(error.message)); },
      resolveImage: src => api.note?.image(src, path, origin),
      importImages: api.note?.importImages ? images => api.note.importImages(images, path, origin) : null,
      onBusy: busy => { root.inert = busy || syncPaused || vaultSwitching || Boolean(root.dataset.quitting); if (busy) status('正在导入图片…'); },
      onError: message => status(message),
      ai: api.noteAi?.transform ? { run: request => api.noteAi.transform({ ...request, root: origin, path, content: editor.text() }),
        cancel: id => api.noteAi.cancel(id), onChunk: listener => api.noteAi.onChunk(listener) } : null,
    });
    // A re-render can rebind while an edit is unsaved; only a clean load sets the baseline.
    // External pages get no baseline: converting them must always save.
    htmlEditor = editor; clean = content === savedContent && editor.managed ? editor.fileText() : null;
    root.querySelector('.hx-external')?.toggleAttribute('hidden', editor.managed);
    root.querySelector('.ws-count').textContent = `${editor.text().length} 字符`;
    const detailsHost = root.querySelector('.note-workarea');
    noteDetails = window.DMNoteDetails.create({ host: detailsHost, path, root: origin, getText: () => editor.text(),
      replaceText: text => editor.replace(text),
      history: historyFor(path, origin, async raw => {
        if (htmlEditor !== editor || activePath !== path) throw new Error('笔记已切换，请重新打开后再恢复。');
        editor.loadFile(raw); content = raw; await saveActive();
        root.querySelector('.hx-external')?.toggleAttribute('hidden', editor.managed);
      }),
      inspect: text => api.workspace.inspect(path, text, origin), save: saveActive, openNote: openFile,
      linkMention: api.workspace.linkMention ? source => api.workspace.linkMention(source, path, origin) : null,
      ai: { api, getText: () => editor.text(), getSavedText: () => savedContent, getSelection: () => editor.selection(),
        canEdit: () => editor.managed && writable(), applyEdit: change => editor.applyEdit(change) },
      onDraft: () => {
        status(noteDetails?.hasDraft() ? '元数据待保存' : content === savedContent ? '已保存' : '待保存');
        clearTimeout(saveTimer);
        if (writable() && noteDetails?.hasDraft()) scheduleSave();
      },
    });
  }

  function bindShell() {
    const formatbar = root.querySelector('.md-formatbar');
    if (formatbar) {
      formatbar.onmousedown = event => { if (event.target.closest('button')) event.preventDefault(); };
      formatbar.onclick = async event => {
        const button = event.target.closest('[data-md-command]');
        if (!button || button.disabled || syncPaused || vaultSwitching) return;
        const action = button.dataset.mdCommand, currentEditor = markdownEditor;
        const textarea = root.querySelector('.ws-editor'), selection = markdownEditor?.view.state.selection.main;
        let options;
        if (action === 'link' || action === 'image') {
          const label = selection ? markdownEditor.view.state.sliceDoc(selection.from, selection.to) : textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
          options = await window.DMMarkdownTools.askDestination(root, action === 'image', label);
          if (!options || !formatbar.isConnected || syncPaused || vaultSwitching) return;
        }
        if (currentEditor) currentEditor.command(action, options);
        else if (textarea) window.DMMarkdownTools.applyTextarea(textarea, action, options);
      };
    }
    root.onclick = async (event) => {
      if (syncPaused || vaultSwitching) return;
      if (modulesReady && section !== "notes") {
        const handled = await modulesInstance.handleClick(event, setSection);
        if (handled) return;
      }
      const treeMenu = root.querySelector(".tree-menu");
      if (treeMenu && !event.target.closest(".tree-menu") && !event.target.closest('[data-action="tree-more"]')) closeTreeMenu();
      const options = root.querySelector(".ws-vault-options[open]");
      if (options && !event.target.closest(".ws-vault-options")) options.open = false;
      const control = event.target.closest("[data-action]");
      if (!control) return;
      if (options && control.closest(".ws-vault-options-panel")) options.open = false;
      const action = control.dataset.action;
      if (syncPaused || vaultSwitching) return;

      if (["app-update-check", "app-update-apply", 'app-update-logs'].includes(action)) {
        await updateUI.handleAction(action);
        return;
      }

      if (action === "open-local-md") { try { await api.note.choose(); } catch (error) { alert(error?.message || "无法打开文件"); } return; }
      if (action === "pkb-setup") { await openPkbSetup(); return; }
      if (action === "pkb-note") { await openPkbNote(); return; }
      if (action === "pkb-search") { openPkbSearch(); return; }
      if (action === "clean-images") { await openImageCleanup(); return; }
      if (action === "inbox-triage") { await openInboxTriage(); return; }
      if (action === "notes-home") { try { await setSection("notes"); } catch (error) { alert(error?.message || "无法返回主页，请先保存笔记。"); } return; }
      if (action === "home-new") { openHomeNote(control.dataset.value); return; }
      if (action === "home-open") { try { await openFile(control.dataset.path); } catch (error) { alert(error?.message || "无法打开笔记，请刷新主页。"); } return; }
      if (action === "home-sort") { homeSort = control.dataset.value === "createdAt" ? "createdAt" : "updatedAt"; renderShell(); return; }
      if (action === "home-fulltext") { openPkbSearch(homeQuery); return; }
      if (action === "open-vault") { await changeVault(); return; }
      if (action === "select-root") { selectedPath = ""; renderShell(); return; }
      if (action === "new-root-file") { openDialog("file", "", "", ""); return; }
      if (action === "new-root-folder") { openDialog("folder", "", "", ""); return; }
      if (action === "note-appearance") { openAppearance(activePath); return; }
      if (action === "html-export") {
        control.closest("details")?.removeAttribute("open");
        const status = root.querySelector(".ws-save-state");
        try {
          await saveActive();
          if (status) status.textContent = control.dataset.format === "pdf" ? "正在生成 PDF…" : "正在导出…";
          const result = await api.note.export(control.dataset.format, activePath, vaultRoot);
          if (status?.isConnected) status.textContent = result ? `已导出：${result.path}` : "已取消导出";
        } catch (error) { if (status?.isConnected) status.textContent = "导出失败"; alert(error?.message || "导出失败，请重试"); }
        return;
      }
      if (action === "html-convert") { htmlEditor?.convert(); root.querySelector(".hx-external")?.setAttribute("hidden", ""); return; }
      if (action === 'appearance-settings') { await openSettingsTab('appearance'); return; }
      if (action === 'quick-note-sync') {
        try {
          await saveActive();
          const result = await modulesInstance?.quickSync();
          if (result?.openSettings) await openSettingsTab('sync');
        } catch (error) { alert(error?.message || '笔记同步失败，请重试。'); }
        return;
      }
      if (action === "section") {
        void setSection(control.dataset.value).catch(error => alert(error?.message || "页面切换失败，请重试。"));
        return;
      }
      if (action === "minimize") void api.window.minimize();
      if (action === "maximize") void api.window.toggleMaximize();
      if (action === "close-window") { await saveActive(); void api.window.close(); }
      if (action === "quit-app") { void api.quitApp(); return; }
      if (action === "refresh") await refreshTree();
      if (action === "new-file") openDialog("file");
      if (action === "new-folder") openDialog("folder");
      if (action === "note-to-tasks") { try { await openNoteTaskDialog(); } catch (error) { alert(error?.message || "无法生成项目任务"); } }
      if (action === "popout-note") {
        try { await saveActive(); await api.note.open(activePath, vaultRoot); activePath = null; content = savedContent = ""; renderShell(); } catch (error) { alert(error.message); }
        return;
      }
      if (action === "view") {
        viewMode = control.dataset.value;
        localStorage.setItem("lumen-workspace-view", viewMode);
        renderShell();
      }

      if (action === "tree-menu-item") {
        const menu = control.closest(".tree-menu");
        const { path, type } = menu.dataset;
        closeTreeMenu();
        runTreeCommand(control.dataset.value, path, type);
        return;
      }
      if (["tree-more", "tree-new-file", "tree-new-folder"].includes(action)) {
        const row = control.closest(".tree-row");
        if (action === "tree-more") {
          const open = root.querySelector(".tree-menu")?.dataset.path === row.dataset.path;
          closeTreeMenu();
          if (!open) openTreeMenu(row, control.getBoundingClientRect());
        } else runTreeCommand(action === "tree-new-file" ? "new-file" : "new-folder", row.dataset.path, row.dataset.type);
        return;
      }
      if (["tree-open", "tree-toggle", "rename", "delete", "appearance"].includes(action)) {
        const row = control.closest(".tree-row");
        const path = row.dataset.path;
        const type = row.dataset.type;
        selectedPath = path;
        if (action === "tree-toggle" || (action === "tree-open" && type === "folder")) {
          const container = row.closest('.ws-tree');
          const scrollTop = container.scrollTop, scrollLeft = container.scrollLeft;
          const restoreFocus = row.contains(document.activeElement);
          toggleFolder(path);
          // Only replace tree rows: the editor, scroll container and its layout survive.
          container.querySelector('[data-tree-nodes]').innerHTML = renderTreeNodes(tree);
          container.querySelector('.tree-root-row')?.classList.toggle('active', selectedPath === '');
          if (restoreFocus) {
            const nextRow = [...container.querySelectorAll('.tree-row')].find(item => item.dataset.path === path);
            nextRow?.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true });
          }
          container.scrollTop = scrollTop; container.scrollLeft = scrollLeft;
          treeScrollByVault.set(vaultRoot, { top: container.scrollTop, left: container.scrollLeft });
        } else if (action === "tree-open") {
          try { await openFile(path); } catch (error) { alert(error.message || '无法打开笔记，请先保存当前内容'); }
        }
        if (action === "rename") openDialog("rename", path, type);
        if (action === "delete") openDialog("delete", path, type);
        if (action === "appearance") openAppearance(path);
      }
    };

    root.oncontextmenu = (event) => {
      const row = event.target.closest(".ws-tree .tree-row");
      if (!row || syncPaused || vaultSwitching) return;
      event.preventDefault();
      openTreeMenu(row, { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY }, { atPointer: true });
    };

    const vaultSelect = root.querySelector(".ws-vault-select");
    if (vaultSelect) vaultSelect.onchange = () => void changeVault(vaultSelect.value === "__open-vault__" ? undefined : vaultSelect.value);
    const homeAsk = root.querySelector("[data-home-ask]");
    if (homeAsk) homeAsk.onsubmit = event => {
      event.preventDefault();
      const question = homeAsk.elements.question.value.trim();
      if (question) openVaultQa(question);
    };
    const homeSearch = root.querySelector("[data-home-search]");
    if (homeSearch) {
      homeSearch.oninput = () => {
        homeQuery = homeSearch.value;
        root.querySelector(".notes-home-results").innerHTML = window.DMNotesHome.renderResults({ tree, query: homeQuery, sort: homeSort });
      };
      homeSearch.onkeydown = async event => {
        if (event.key === "Enter") {
          event.preventDefault();
          const file = window.DMNotesHome.select(window.DMNotesHome.filesFromTree(tree), homeQuery, homeSort)[0];
          if (file) { try { await openFile(file.path); } catch (error) { alert(error?.message || "无法打开笔记"); } }
        }
      };
    }

    appearance.bind(root);

    const host = root.querySelector('.ws-live-editor');
    if (host && window.DMMarkdownEditor) {
      markdownEditor = window.DMMarkdownEditor(host, { content, mode: 'live',
        resolveImage: src => api.note.image(src, activePath, vaultRoot),
        onSave: () => { void saveActive().catch(error => alert(error.message)); },
        onChange: text => {
          content = text;
          noteDetails?.onTextChanged();
          root.querySelector('.ws-count').textContent = `${content.length} 字符`;
          root.querySelector('.ws-save-state').textContent = '待保存';
          clearTimeout(saveTimer); saveTimer = setTimeout(() => { void saveActive().catch(error => { const status = root.querySelector('.ws-save-state'); if(status) status.textContent = error.message; }); }, 650);
        } });
      host.addEventListener('md-source-request', () => { viewMode = 'edit'; renderShell(); });
    }
    const editor = root.querySelector(".ws-editor");
    if (editor) {
      editor.oninput = () => {
        content = editor.value;
        noteDetails?.onTextChanged();
        root.querySelector(".ws-preview").innerHTML = renderMarkdown(content);
        if (api.note) window.DMNoteImages.hydrateImages(root.querySelector(".ws-preview"), src => api.note.image(src, activePath, vaultRoot));
        root.querySelector(".ws-count").textContent = `${content.length} 字符`;
        root.querySelector(".ws-save-state").textContent = "保存中…";
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          void saveActive().catch((error) => {
            const status = root.querySelector(".ws-save-state");
            if (status) status.textContent = error?.message || "保存失败，请重试";
          });
        }, 650);
      };
      editor.onkeydown = (event) => {
        if (event.key === "Tab") {
          event.preventDefault();
          const start = editor.selectionStart;
          editor.setRangeText("  ", start, editor.selectionEnd, "end");
          editor.dispatchEvent(new Event("input"));
        }
      };
    }

    const htmlHost = root.querySelector('.ws-html-editor');
    if (htmlHost && activePath) void bindHtmlNote(htmlHost);
    const detailsHost = root.querySelector('.note-workarea');
    if (detailsHost && activePath && !htmlHost) {
      const path = activePath, origin = vaultRoot;
      const replaceText = text => {
        content = text;
        if (markdownEditor) markdownEditor.replace(text);
        if (editor) editor.value = text;
        root.querySelector('.ws-preview').innerHTML = renderMarkdown(text);
        root.querySelector('.ws-count').textContent = `${text.length} 字符`;
      };
      noteDetails = window.DMNoteDetails.create({ host: detailsHost, path, root: origin, getText: () => content,
        replaceText,
        history: historyFor(path, origin, async raw => {
          if (activePath !== path || vaultRoot !== origin) throw new Error('笔记已切换，请重新打开后再恢复。');
          replaceText(raw); await saveActive();
        }),
        inspect: text => api.workspace.inspect(path, text, origin), save: saveActive, openNote: openFile,
        linkMention: api.workspace.linkMention ? source => api.workspace.linkMention(source, path, origin) : null,
        ai: { api, getText: () => markdownEditor ? markdownEditor.text() : editor ? editor.value : content,
          getSavedText: () => savedContent,
          getSelection: () => markdownEditor ? markdownEditor.selection() : { from: editor?.selectionStart || 0, to: editor?.selectionEnd || 0 },
          canEdit: () => !syncPaused && !vaultSwitching && !root.dataset.quitting && activePath === path && vaultRoot === origin && viewMode !== 'preview',
          applyEdit: change => {
            if (markdownEditor) markdownEditor.applyEdit(change);
            else if (editor) {
              if (editor.value !== change.base) throw new Error('笔记已变化，请重新预览。');
              editor.focus(); editor.setSelectionRange(change.from, change.to);
              if (!document.execCommand('insertText', false, change.insert)) {
                editor.setRangeText(change.insert, change.from, change.to, 'end'); editor.dispatchEvent(new Event('input'));
              }
            }
          } },
        onDraft: () => {
          const status = root.querySelector('.ws-save-state');
          if (status) status.textContent = noteDetails?.hasDraft() ? '元数据待保存' : content === savedContent ? '已保存' : '待保存';
          clearTimeout(saveTimer);
          if (!syncPaused && !vaultSwitching && noteDetails?.hasDraft()) saveTimer = setTimeout(() => { void saveActive().catch(error => { if (status?.isConnected) status.textContent = error.message; }); }, 650);
        },
      });
    }

    const imageHost = root.querySelector('.ws-editor-area:not(.view-html)');
    if (imageHost && api.note?.importImages) {
      const targetPath = activePath, targetRoot = vaultRoot;
      noteImageTransfer = window.DMNoteImages.attachImageImport(imageHost, {
        canImport: () => !syncPaused && !vaultSwitching && viewMode !== 'preview' && !root.dataset.quitting,
        getSelection: event => {
          if (!markdownEditor) return { from: editor.selectionStart, to: editor.selectionEnd };
          const cursor = event.type === 'drop' ? markdownEditor.view.posAtCoords({ x: event.clientX, y: event.clientY }) : null;
          return cursor === null ? markdownEditor.view.state.selection.main : { from: cursor, to: cursor };
        },
        importImages: images => api.note.importImages(images, targetPath, targetRoot),
        insert: (markdown, selection) => {
          if (markdownEditor) markdownEditor.insertImageMarkdown(markdown, selection);
          else { const change = window.DMNoteImages.imageInsertion(editor.value, markdown, selection); editor.setRangeText(change.insert, change.from, change.to, 'end'); editor.dispatchEvent(new Event('input', { bubbles: true })); }
        },
        onBusy: busy => { root.inert = busy || syncPaused || vaultSwitching || Boolean(root.dataset.quitting); if (busy) root.querySelector('.ws-save-state').textContent = '正在导入图片…'; },
        onError: message => { root.querySelector('.ws-save-state').textContent = message; },
      });
      window.DMNoteImages.hydrateImages(root.querySelector('.ws-preview'), src => api.note.image(src, targetPath, targetRoot));
    }

    const resizer = root.querySelector(".ws-resizer");
    const sidebar = root.querySelector(".ws-sidebar");
    if (resizer && sidebar) {
      const resizeSidebar = (value, persist = false) => {
        sidebarWidth = persist ? window.DMTreeState.saveWidth(localStorage, value) : window.DMTreeState.clampWidth(value);
        root.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
        resizer.setAttribute('aria-valuenow', String(sidebarWidth));
      };
      resizer.onmousedown = (event) => {
        event.preventDefault();
        resizer.classList.add("dragging");
        const startX = event.clientX;
        const startWidth = sidebar.getBoundingClientRect().width;
        const move = (moveEvent) => {
          resizeSidebar(startWidth + moveEvent.clientX - startX);
        };
        const up = () => {
          resizeSidebar(sidebarWidth, true);
          resizer.classList.remove("dragging");
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      };
      resizer.onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const width = sidebar.getBoundingClientRect().width + (event.key === "ArrowRight" ? 16 : -16);
        resizeSidebar(width, true);
      };
    }

    const editorResizer = root.querySelector(".ws-editor-resizer");
    const editorArea = root.querySelector(".ws-editor-area");
    if (editorResizer && editorArea) {
      editorResizer.onmousedown = (event) => {
        event.preventDefault();
        editorResizer.classList.add("dragging");
        const bounds = editorArea.getBoundingClientRect();
        const move = (moveEvent) => {
          editorWidth = Math.max(25, Math.min(75, ((moveEvent.clientX - bounds.left) / bounds.width) * 100));
          root.style.setProperty("--editor-width", `${editorWidth}%`);
        };
        const up = () => {
          editorResizer.classList.remove("dragging");
          localStorage.setItem("lumen-workspace-editor-width", String(editorWidth));
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      };
      editorResizer.onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        editorWidth = Math.max(25, Math.min(75, editorWidth + (event.key === "ArrowRight" ? 5 : -5)));
        root.style.setProperty("--editor-width", `${editorWidth}%`);
        localStorage.setItem("lumen-workspace-editor-width", String(editorWidth));
      };
    }
  }

  function applyTree(result) {
    const changed = vaultRoot !== result.root;
    if (changed) {
      if (vaultRoot) persistExpanded();
      activePath = null;
      homeQuery = "";
      selectedPath = "";
      content = "";
      savedContent = "";
      expandedRestored = false;
      closeDialog();
      closePalette();
    }
    tree = result.tree;
    vaultRoot = result.root;
    reconcileExpanded();
    return changed;
  }

  async function loadVaults() {
    if (api.vaults) {
      const result = await api.vaults.list();
      if (result.success === false) throw new Error(result.error || "无法加载笔记库");
      vaults = result.vaults;
    }
  }

  async function changeVault(target) {
    if (!api.vaults || syncPaused || vaultSwitching || target === vaultRoot) return;
    vaultSwitching = true;
    root.inert = true;
    try {
      await saveActive();
      persistExpanded();
      const result = target ? await api.vaults.select(target) : await api.vaults.open();
      if (result.success === false && !result.canceled) throw new Error(result.error || "切换笔记库失败");
      await loadVaults();
      await reloadSyncedNotes();
    } catch (error) {
      // A renderer reload can fail after the main process has committed the switch.
      // Reconcile with the actual root instead of leaving an old document writable.
      try { await reloadSyncedNotes(); } catch {}
      alert(error?.message || "切换笔记库失败，请重试");
    } finally {
      vaultSwitching = false;
      root.inert = syncPaused;
      renderShell();
    }
  }

  async function refreshTree(preferredPath = null) {
    const origin = vaultRoot;
    const result = await api.workspace.list();
    if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
    const changed = applyTree(result);
    if (preferredPath && !changed) selectedPath = preferredPath;
    renderShell();
  }

  async function openFile(path) {
    if (syncPaused || vaultSwitching) return;
    const navigation = ++noteNavigation;
    const origin = vaultRoot;
    await saveActive();
    if (syncPaused || vaultSwitching || origin !== vaultRoot || navigation !== noteNavigation) return;
    if (await api.note?.focusExisting?.(path)) return;
    const nextContent = await api.workspace.read(path);
    if (syncPaused || vaultSwitching || origin !== vaultRoot || navigation !== noteNavigation) return;
    activePath = path;
    selectedPath = path;
    content = nextContent;
    savedContent = content;
    expandAncestors(path);
    renderShell();
  }

  function saveActive() {
    markdownEditor?.text();
    clearTimeout(saveTimer);
    const request = saveInFlight.catch(() => {}).then(async () => {
      await noteImageTransfer?.flush();
      await htmlEditor?.flush();
      noteDetails?.flush();
      if (!activePath || content === savedContent) return;
      const target = activePath;
      const snapshot = content;
      await api.workspace.write(target, snapshot, savedContent);
      if (activePath === target) savedContent = snapshot;
      const status = root.querySelector(".ws-save-state");
      if (status) status.textContent = content === savedContent ? "已保存" : "保存中…";
    });
    saveInFlight = request;
    return request;
  }

  async function reloadSyncedNotes() {
    const changed = applyTree(await api.workspace.list());
    if (changed) {
      await loadVaults();
      if (modulesReady) await modulesInstance.reloadVault();
    } else if (modulesReady) {
      await modulesInstance.reloadSyncedTasks();
    }
    if (activePath && content === savedContent) {
      if (flatten(tree, "file").some((file) => file.path === activePath)) {
        content = await api.workspace.read(activePath);
        savedContent = content;
      } else {
        activePath = null;
        selectedPath = "";
        content = "";
        savedContent = "";
      }
    }
    renderShell();
  }

  api.onBeforeQuit?.(async (phase) => {
    if (phase === "resume") {
      delete root.dataset.quitting;
      root.inert = syncPaused || vaultSwitching;
      return;
    }
    root.dataset.quitting = "true";
    root.inert = true;
    if (phase === "prepare") await saveActive();
  });

  api.githubSync?.onEditor(async ({ phase, background }) => {
    if (phase === "flush") { await saveActive(); return; }
    if (phase === "prepare") {
      const view = markdownEditor?.view;
      const textarea = root.querySelector('.ws-editor');
      syncEditorPosition = background && activePath ? {
        path: activePath, focused: view?.hasFocus || document.activeElement === textarea,
        anchor: view?.state.selection.main.anchor ?? textarea?.selectionStart ?? 0,
        head: view?.state.selection.main.head ?? textarea?.selectionEnd ?? 0,
        scrollTop: view?.scrollDOM.scrollTop ?? textarea?.scrollTop ?? 0,
      } : null;
      syncPaused = true;
      root.inert = true;
      syncDraftBlocked = false;
      try {
        if (background && (dialog || paletteOpen || root.querySelector('[role="dialog"]'))) {
          throw new Error("当前有未完成的编辑，请关闭后再次同步。");
        }
        if (root.querySelector(".ws-note-task-dialog [data-candidate]")) {
          throw new Error("请先完成或关闭从笔记生成任务的窗口。");
        }
        if (modulesReady) modulesInstance.prepareSync();
      } catch (error) {
        syncDraftBlocked = true;
        throw error;
      }
      closeDialog();
      closePalette();
      await saveActive();
    } else {
      try {
        // A rejected prepare never changes the vault. Keep its unsaved form DOM.
        if (syncDraftBlocked) return;
        await reloadSyncedNotes();
      } catch (error) {
        // Never leave a saved document from an unknown root writable after a switch.
        // A dirty draft means prepare failed, so the main process kept the old vault.
        if (content === savedContent) {
          activePath = null;
          selectedPath = "";
          content = "";
          savedContent = "";
          tree = [];
          renderShell();
        }
        throw error;
      } finally {
        syncDraftBlocked = false;
        syncPaused = false;
        root.inert = root.dataset?.quitting === "true" || vaultSwitching;
        const position = syncEditorPosition;
        syncEditorPosition = null;
        if (position?.path === activePath && position.focused) {
          const view = markdownEditor?.view;
          const textarea = root.querySelector('.ws-editor');
          if (view) {
            view.dispatch({ selection: { anchor: Math.min(position.anchor, view.state.doc.length), head: Math.min(position.head, view.state.doc.length) } });
            view.focus(); view.scrollDOM.scrollTop = position.scrollTop;
          } else if (textarea) {
            textarea.setSelectionRange(position.anchor, position.head);
            textarea.focus(); textarea.scrollTop = position.scrollTop;
          }
        }
      }
    }
  });

  async function openPkbSetup() {
    if (!api.pkb || syncPaused || vaultSwitching) return;
    closePalette();
    const origin = vaultRoot;
    try {
      await saveActive();
      const plan = await api.pkb.preview(origin);
      if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
      closeDialog();
      dialog = { kind: "pkb" };
      root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><div class="ws-dialog ws-pkb-dialog" role="dialog" aria-modal="true" aria-label="PKB 设置">
        <strong>${plan.status.initialized ? "PKB 已启用 · 补齐目录与模板" : "建立长期个人知识库"}</strong>
        <p>只新增缺少的文件，不覆盖、不搬迁现有笔记。旧任务和项目 JSON 保留原位。</p>
        <p>80_Vault 不是加密保险库。敏感原件请使用独立加密存储；保护目录有文件时会阻止整个同步。</p>
        <p>${plan.directories.length} 个待建目录 · ${plan.files.length} 个待建文件</p>
        <div class="ws-pkb-plan">${[...plan.warnings, ...plan.directories, ...plan.files].map((item) => `<div>${esc(item)}</div>`).join("")}</div>
        <div class="ws-dialog-actions"><button class="ws-btn" data-pkb="cancel">取消</button><button class="ws-btn primary" data-pkb="initialize">确认并建立</button></div>
      </div></div>`);
      root.querySelector('[data-pkb="cancel"]').onclick = closeDialog;
      root.querySelector('[data-pkb="initialize"]').onclick = async () => {
        if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
        closeDialog();
        try {
          const result = await api.pkb.initialize(origin);
          if (result.canceled || syncPaused || vaultSwitching || origin !== vaultRoot) return;
          await refreshTree();
          expandAncestors("_System/index.md");
          await openFile("_System/index.md");
        } catch (error) { alert(error?.message || "PKB 初始化失败，原笔记未搬迁"); }
      };
    } catch (error) { alert(error?.message || "无法预览 PKB 初始化"); }
  }

  // New notes are HTML block notes. Markdown stays one click away as a secondary
  // "创建为 Markdown" button, so creating never asks for a format first.
  const markdownButton = attributes => `<button type="button" class="ws-btn ws-btn-quiet" ${attributes} title="创建为纯文本 Markdown 笔记">创建为 Markdown</button>`;
  // Optional brief: the new note opens with the AI panel and a pre-filled request.
  // Nothing is sent until the user presses 发送, and writing still goes through preview.
  function aiBrief() {
    return api.noteAi?.chat ? `<label class="ws-ai-brief">AI 起草（可选）<textarea name="ai-brief" rows="2" maxlength="2000" placeholder="例如：整理成产品评审纪要，包含议程表格和行动项"></textarea></label>` : "";
  }
  function briefOf(container) { return container?.querySelector('[name="ai-brief"]')?.value.trim() || ""; }
  function prepareAiDraft(brief, root, path) {
    if (!brief) return;
    window.DMNoteDetails.prepare(root, path, { tab: "ai", draft: `请根据以下要求为当前笔记起草正文。使用标题分层、要点列表，适合时使用表格，直接输出可写入笔记的正文：\n${brief}` });
  }
  function openHomeNote(type) {
    if (syncPaused || vaultSwitching) return;
    const kind = window.DMNotesHome.kind(type);
    const origin = vaultRoot;
    const navigation = noteNavigation;
    closeDialog(); closePalette();
    dialog = { kind: "home-note" };
    const defaultTitle = type === "daily" ? window.DMNotesHome.localDay() : `未命名${kind.label}`;
    root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><form class="ws-dialog" data-home-create role="dialog" aria-modal="true" aria-label="新建${attr(kind.label)}">
      <strong>新建${esc(kind.label)}</strong><label>笔记标题<input class="ws-dialog-input" name="title" aria-label="笔记标题" maxlength="120" value="${type === "daily" ? defaultTitle : ""}" placeholder="${attr(defaultTitle)}" /></label>${aiBrief()}
      <p>${esc(kind.hint)}。可直接创建，之后再修改标题。${type === "project" ? "此处创建项目文档，不会新增任务模块项目。" : ""}</p>
      <p class="module-error" data-home-create-error role="alert" hidden></p>
      <div class="ws-dialog-actions"><button type="button" class="ws-btn" data-home-cancel>取消</button>${markdownButton('data-home-markdown')}<button type="submit" class="ws-btn primary">创建并打开</button></div>
    </form></div>`);
    const form = root.querySelector("[data-home-create]");
    const submit = form.querySelector('[type="submit"]');
    form.querySelector("[data-home-cancel]").onclick = closeDialog;
    form.querySelector("[data-home-markdown]").onclick = () => { form.dataset.format = "md"; form.requestSubmit(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || syncPaused || vaultSwitching || origin !== vaultRoot) return;
      submit.disabled = true;
      try {
        await saveActive();
        if (syncPaused || vaultSwitching || origin !== vaultRoot || !form.isConnected) return;
        const result = await api.workspace.createNote({ root: origin, type, title: form.elements.title.value.trim() || defaultTitle, format: form.dataset.format === "md" ? "md" : "html" });
        if (syncPaused || vaultSwitching || origin !== vaultRoot || navigation !== noteNavigation || !form.isConnected) return;
        prepareAiDraft(briefOf(form), origin, result.path);
        closeDialog();
        expandAncestors(result.path);
        await refreshTree(result.path);
        await openFile(result.path);
      } catch (error) {
        if (form.isConnected) {
          const message = form.querySelector("[data-home-create-error]");
          message.textContent = error?.message || "创建失败，请重试"; message.hidden = false;
        }
      } finally { submit.disabled = false; }
    };
    form.querySelector("input").focus();
  }

  async function openPkbNote() {
    if (!api.pkb || syncPaused || vaultSwitching) return;
    closePalette();
    const origin = vaultRoot;
    try {
      const plan = await api.pkb.preview(origin);
      if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
      if (!plan.status.initialized) { await openPkbSetup(); return; }
      closeDialog();
      dialog = { kind: "pkb-note" };
      root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><div class="ws-dialog" role="dialog" aria-modal="true" aria-label="模板笔记">
        <strong>从模板创建</strong>
        <label class="ws-create-location">类型<select class="ws-pkb-type"><option value="note">知识笔记</option><option value="daily">日记</option><option value="meeting">会议记录</option><option value="person">人物档案</option><option value="project">项目概览文档</option></select></label>
        <input class="ws-dialog-input" aria-label="笔记标题" placeholder="输入标题" />
        <p>包含稳定 ID、类型、日期和敏感等级。项目模板仅创建文档，不会新增任务模块中的项目。</p>
        <div class="ws-dialog-actions"><button class="ws-btn" data-pkb="cancel">取消</button>${markdownButton('data-pkb="create-md"')}<button class="ws-btn primary" data-pkb="create">创建</button></div>
      </div></div>`);
      root.querySelector('[data-pkb="cancel"]').onclick = closeDialog;
      const createPkbNote = async format => {
        const title = root.querySelector(".ws-dialog-input")?.value.trim();
        const type = root.querySelector(".ws-pkb-type")?.value;
        if (!title || syncPaused || vaultSwitching || origin !== vaultRoot) return;
        const button = root.querySelector('[data-pkb="create"]');
        button.disabled = true;
        try {
          await saveActive();
          if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
          const result = await api.pkb.createNote({ root: origin, type, title, format });
          if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
          closeDialog();
          expandAncestors(result.path);
          await refreshTree(result.path);
          await openFile(result.path);
        } catch (error) { alert(error?.message || "模板笔记创建失败"); }
        finally { button.disabled = false; }
      };
      root.querySelector('[data-pkb="create"]').onclick = () => createPkbNote("html");
      root.querySelector('[data-pkb="create-md"]').onclick = () => createPkbNote("md");
      root.querySelector(".ws-dialog-input").focus();
    } catch (error) { alert(error?.message || "无法读取 PKB 配置"); }
  }

  // Unused images: list, let the user untick, then move to the system Trash.
  async function openImageCleanup() {
    if (syncPaused || vaultSwitching) return;
    const origin = vaultRoot;
    let items;
    try { await saveActive(); items = await api.workspace.unusedImages(); }
    catch (error) { alert(error?.message || "无法扫描图片"); return; }
    if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
    closeDialog(); closePalette();
    dialog = { kind: "clean-images" };
    const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    const total = items.reduce((sum, item) => sum + item.size, 0);
    root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><form class="ws-dialog ws-clean-dialog" role="dialog" aria-modal="true" aria-label="清理未使用的图片">
      <strong>清理未使用的图片</strong>
      ${items.length ? `<p>找到 ${items.length} 张没有任何笔记使用的图片，共 ${size(total)}。确认后移到系统废纸篓，需要时可从废纸篓恢复。最近 10 分钟内的新图片不会列出。</p>
        <label class="ws-clean-all"><input type="checkbox" data-clean-all checked> 全选</label>
        <div class="ws-clean-list">${items.map(item => `<label><input type="checkbox" name="image" value="${attr(item.path)}" checked><span title="${attr(item.path)}">${esc(item.path)}</span><small>${size(item.size)} · ${new Date(item.updatedAt).toLocaleDateString("zh-CN")}</small></label>`).join("")}</div>`
        : `<p>没有找到未使用的图片。</p>`}
      <p class="module-error" data-clean-error role="alert" hidden></p>
      <div class="ws-dialog-actions"><button type="button" class="ws-btn" data-clean-cancel>${items.length ? "取消" : "关闭"}</button>${items.length ? `<button type="submit" class="ws-btn primary">移到废纸篓</button>` : ""}</div>
    </form></div>`);
    const form = root.querySelector(".ws-clean-dialog");
    form.querySelector("[data-clean-cancel]").onclick = closeDialog;
    const all = form.querySelector("[data-clean-all]");
    if (all) all.onchange = () => form.querySelectorAll('[name="image"]').forEach(box => { box.checked = all.checked; });
    form.onsubmit = async event => {
      event.preventDefault();
      const paths = [...form.querySelectorAll('[name="image"]:checked')].map(box => box.value);
      if (!paths.length || syncPaused || vaultSwitching || origin !== vaultRoot) return;
      const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
      try {
        const result = await api.workspace.trashImages(paths);
        closeDialog();
        alert(`已将 ${result.trashed} 张图片移到废纸篓${result.skipped ? `，${result.skipped} 张因已被重新使用或已不存在而保留` : ""}。`);
      } catch (error) {
        const box = form.querySelector("[data-clean-error]"); box.hidden = false; box.textContent = error?.message || "清理失败，请重试";
        submit.disabled = false;
      }
    };
  }

  // ---------- Ask the vault ----------
  const qaListeners = new Map();
  api.vaultQa?.onEvent(payload => qaListeners.get(payload.requestId)?.(payload));
  function openVaultQa(initialQuestion) {
    if (!api.vaultQa || syncPaused || vaultSwitching) return;
    closeDialog(); closePalette();
    const origin = vaultRoot;
    const state = { question: initialQuestion, text: "", sources: [], status: "idle", error: "", requestId: "", saved: "" };
    const current = dialog = { kind: "vault-qa", returnFocus: document.activeElement,
      onClose: () => { if (state.requestId) { void api.vaultQa.cancel(state.requestId); qaListeners.delete(state.requestId); } state.requestId = ""; } };
    let form = null, frame = 0;
    const stale = () => dialog !== current || syncPaused || vaultSwitching || origin !== vaultRoot;
    function answerHtml() {
      if (!state.text) return state.status === "asking" ? `<p class="ws-qa-wait" role="status">${state.sources.length ? `正在根据 ${state.sources.length} 段笔记回答…` : "正在检索笔记…"}</p>` : "";
      const html = window.DOMPurify.sanitize(window.marked.parse(state.text, { gfm: true, breaks: false }), { USE_PROFILES: { html: true } });
      // Citations become buttons that open the cited note.
      return html.replace(/\[N(\d{1,2})\]/g, (match, number) => {
        const source = state.sources.find(item => item.id === `N${number}`);
        return source ? `<button type="button" class="ws-qa-cite" data-qa-open="${attr(source.path)}" title="${attr(source.title)} · ${attr(source.path)}">N${number}</button>` : match;
      });
    }
    function view() {
      const asking = state.status === "asking";
      return `<strong>问笔记库</strong>
        <div class="ws-qa-ask"><input data-qa-question value="${attr(state.question)}" maxlength="2000" aria-label="问题" ${asking ? "disabled" : ""}><button type="submit" class="ws-btn primary" ${asking ? "disabled" : ""}>提问</button></div>
        <div class="ws-qa-answer" aria-live="polite">${answerHtml()}</div>
        ${state.sources.length ? `<details class="ws-qa-sources" ${state.text ? "" : "open"}><summary>参考了 ${state.sources.length} 段笔记</summary>${state.sources.map(source => `<button type="button" data-qa-open="${attr(source.path)}"><b>${source.id}</b><span><strong>${esc(source.title)}${source.heading ? ` · ${esc(source.heading)}` : ""}</strong><small>${esc(source.excerpt)}</small></span></button>`).join("")}</details>` : ""}
        <p class="ws-qa-note">在本机检索相关笔记段落，只把这些段落和问题发送给 AI；受保护目录和敏感笔记不会被检索。</p>
        <p class="module-error" role="alert" ${state.error ? "" : "hidden"}>${esc(state.error)}</p>
        ${state.saved ? `<p class="ws-qa-saved">已保存为 <button type="button" class="ws-qa-cite" data-qa-open="${attr(state.saved)}">${esc(state.saved)}</button></p>` : ""}
        <div class="ws-dialog-actions">
          ${asking ? `<button type="button" class="ws-btn" data-qa-stop>停止</button>` : ""}
          ${!asking && state.text && state.sources.length && !state.saved ? `<button type="button" class="ws-btn" data-qa-save>保存为笔记</button>` : ""}
          <button type="button" class="ws-btn" data-qa-close>关闭</button>
        </div>`;
    }
    function render() {
      if (!form) return;
      const answer = form.querySelector(".ws-qa-answer");
      const atBottom = !answer || answer.scrollHeight - answer.scrollTop - answer.clientHeight < 24;
      const focused = document.activeElement?.matches?.("[data-qa-question]");
      form.innerHTML = view();
      const next = form.querySelector(".ws-qa-answer");
      if (atBottom) next.scrollTop = next.scrollHeight;
      if (focused || state.status !== "asking") form.querySelector("[data-qa-question]:not(:disabled)")?.focus({ preventScroll: true });
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
    function mount() {
      root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><form class="ws-dialog ws-qa-dialog" role="dialog" aria-modal="true" aria-label="问笔记库"></form></div>`);
      form = root.querySelector(".ws-qa-dialog");
      form.onsubmit = event => { event.preventDefault(); const value = form.querySelector("[data-qa-question]")?.value.trim(); if (value) void ask(value); };
      form.onclick = async event => {
        if (event.target.closest("[data-qa-close]")) { closeDialog(); return; }
        if (event.target.closest("[data-qa-stop]")) { if (state.requestId) void api.vaultQa.cancel(state.requestId); return; }
        const open = event.target.closest("[data-qa-open]");
        if (open) { const target = open.dataset.qaOpen; closeDialog(); try { await openFile(target); } catch (error) { alert(error?.message || "无法打开笔记"); } return; }
        if (event.target.closest("[data-qa-save]")) {
          try {
            const result = await api.vaultQa.save({ root: origin, title: state.question, body: state.text, sources: state.sources.map(({ id, path, title }) => ({ id, path, title })) });
            if (stale()) return;
            state.saved = result.path; render();
            void refreshTree().catch(() => {});
          } catch (error) { state.error = error?.message || "保存失败"; render(); }
        }
      };
    }
    async function ask(question) {
      if (state.status === "asking" || stale()) return;
      const requestId = `vault-qa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      Object.assign(state, { question, text: "", sources: [], status: "asking", error: "", requestId, saved: "" });
      qaListeners.set(requestId, payload => {
        if (dialog !== current || state.requestId !== requestId) return;
        if (payload.sources) state.sources = payload.sources;
        if (payload.chunk) state.text += payload.chunk;
        schedule();
      });
      render();
      try {
        const result = await api.vaultQa.ask({ root: origin, question, requestId });
        if (dialog !== current || state.requestId !== requestId) return;
        state.text = result.text; state.sources = result.sources;
      } catch (error) {
        if (dialog !== current || state.requestId !== requestId) return;
        state.error = /abort|cancel|已停止|已取消/i.test(error?.message || "") ? (state.text ? "已停止，保留已生成的部分。" : "已停止。") : error?.message || "提问失败，请重试";
      }
      qaListeners.delete(requestId);
      state.status = "done"; state.requestId = "";
      render();
    }
    current.remount = () => { if (!form?.isConnected) { mount(); render(); } };
    mount();
    void ask(initialQuestion);
  }

  // ---------- AI inbox triage ----------
  async function openInboxTriage() {
    if (!api.workspace.inbox || syncPaused || vaultSwitching) return;
    const origin = vaultRoot;
    let listing;
    try { await saveActive(); listing = await api.workspace.inbox.list(origin); }
    catch (error) { alert(error?.message || "无法读取收件箱"); return; }
    if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
    closeDialog(); closePalette();
    const MAX = 15;
    const state = { step: "pick", selected: new Set(listing.items.slice(0, 10).map(item => item.path)), suggestions: [], folders: [], results: [], error: "", requestId: "" };
    const current = dialog = { kind: "inbox-triage", returnFocus: document.activeElement,
      onClose: () => { if (state.requestId) void api.workspace.inbox.cancel(state.requestId); state.requestId = ""; } };
    const stale = () => dialog !== current || syncPaused || vaultSwitching || origin !== vaultRoot;
    const parentOf = file => file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const stemOf = file => window.DMNoteFormats.stripExtension(file.split("/").pop());
    const when = time => time ? new Date(time).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "";
    let form = null;
    // Refreshing the tree re-renders the page; the dialog mounts again afterwards.
    function mount() {
      root.insertAdjacentHTML("beforeend", `<div class="ws-dialog-backdrop"><form class="ws-dialog ws-triage-dialog" role="dialog" aria-modal="true" aria-label="整理收件箱"></form></div>`);
      form = root.querySelector(".ws-triage-dialog");
      form.onchange = onChange; form.onclick = onClick; form.onsubmit = onSubmit;
    }

    function pickView() {
      if (!listing.items.length) return `<p>收件箱是空的${listing.skipped ? `（另有 ${listing.skipped} 篇标记为敏感或位于受保护目录，不会发送给 AI）` : ""}。收件箱包括 ${listing.roots.map(esc).join("、") || "快速便签与截图目录"}。</p>`;
      return `<p>选择要整理的笔记（每次最多 ${MAX} 篇）。AI 会建议归档文件夹、更清晰的标题、相关笔记链接和待办任务，确认后才会执行。</p>
        <p class="ws-triage-privacy">将发送所选笔记的正文（每篇最多 4,000 字）、笔记库的文件夹列表和其他笔记的路径给已配置的 AI 服务。${listing.skipped ? `${listing.skipped} 篇敏感或受保护的笔记已排除。` : ""}</p>
        <label class="ws-clean-all"><input type="checkbox" data-triage-all ${state.selected.size === Math.min(MAX, listing.items.length) ? "checked" : ""}> 选择最近 ${Math.min(MAX, listing.items.length)} 篇</label>
        <div class="ws-clean-list ws-triage-list">${listing.items.map(item => `<label><input type="checkbox" name="note" value="${attr(item.path)}" ${state.selected.has(item.path) ? "checked" : ""} ${!state.selected.has(item.path) && state.selected.size >= MAX ? "disabled" : ""}>
          <span title="${attr(item.path)}"><b>${esc(item.title)}</b>${item.excerpt ? ` · ${esc(item.excerpt)}` : ""}</span><small>${when(item.updatedAt)}</small></label>`).join("")}</div>
        <p class="ws-triage-count">已选 ${state.selected.size} 篇${listing.total > listing.items.length ? `，收件箱共 ${listing.total} 篇，仅显示最近 ${listing.items.length} 篇` : ""}</p>`;
    }
    function folderOptions(selected) {
      const options = new Set(["", ...state.folders]);
      if (selected) options.add(selected);
      return [...options].map(folder => `<option value="${attr(folder)}" ${folder === selected ? "selected" : ""}>${folder ? esc(folder) : "根目录"}</option>`).join("");
    }
    function reviewView() {
      return `<p>逐项确认 AI 的建议，取消勾选的项目不会执行。执行前每篇笔记都会先保存一个历史版本。</p>
        <div class="ws-triage-cards">${state.suggestions.map((item, index) => {
          const parent = item.move ? item.move.parent : parentOf(item.path);
          const nothing = !item.move && !item.rename && !item.links.length && !item.tasks.length;
          return `<section class="ws-triage-card" data-index="${index}">
            <header><div><strong>${esc(item.title)}</strong><small>${esc(item.path)}</small></div><label class="ws-triage-skip"><input type="checkbox" data-triage-skip ${nothing ? "checked" : ""}> 跳过</label></header>
            ${item.reason ? `<p class="ws-triage-reason">${esc(item.reason)}</p>` : ""}
            <label class="ws-triage-row"><input type="checkbox" data-triage-move ${item.move ? "checked" : ""}><span>移动到</span>
              <select data-triage-parent aria-label="目标文件夹">${folderOptions(parent)}</select>
              <input data-triage-new-folder value="${attr(item.move?.newFolder || "")}" placeholder="新建子文件夹（可选）" aria-label="新建子文件夹"></label>
            <label class="ws-triage-row"><input type="checkbox" data-triage-rename ${item.rename ? "checked" : ""}><span>重命名为</span>
              <input data-triage-title value="${attr(item.rename || stemOf(item.path))}" aria-label="新标题"></label>
            ${item.links.map(link => `<label class="ws-triage-row"><input type="checkbox" data-triage-link value="${attr(link.path)}" checked><span>添加链接</span><code title="${attr(link.path)}">[[${esc(link.title)}]]</code></label>`).join("")}
            ${item.tasks.map(task => `<label class="ws-triage-row"><input type="checkbox" data-triage-task checked><span>创建任务</span><input data-triage-task-text value="${attr(task)}" aria-label="任务标题"></label>`).join("")}
          </section>`;
        }).join("")}</div>`;
    }
    function doneView() {
      const ok = state.results.filter(item => !item.error);
      return `<p>已整理 ${ok.length} 篇笔记${state.results.length > ok.length ? `，${state.results.length - ok.length} 篇未完成` : ""}。如需撤回，可在笔记的「历史」中恢复“整理收件箱前”的版本。</p>
        <div class="ws-clean-list ws-triage-results">${state.results.map(item => `<div class="${item.error ? "failed" : ""}"><b>${item.error ? "✕" : "✓"} ${esc(stemOf(item.newPath || item.path))}</b>
          <small>${item.error ? esc(item.error) : esc(item.done.join("，") || "无变化")}</small></div>`).join("")}</div>`;
    }
    function selectedChanges() {
      return [...form.querySelectorAll(".ws-triage-card")].map(card => {
        const item = state.suggestions[Number(card.dataset.index)];
        if (card.querySelector("[data-triage-skip]").checked) return null;
        const change = { path: item.path, move: null, rename: "", links: [], tasks: [] };
        if (card.querySelector("[data-triage-move]").checked) {
          const parent = card.querySelector("[data-triage-parent]").value, newFolder = card.querySelector("[data-triage-new-folder]").value.trim();
          if (newFolder || parent !== parentOf(item.path)) change.move = { parent, newFolder };
        }
        if (card.querySelector("[data-triage-rename]").checked) {
          const title = card.querySelector("[data-triage-title]").value.trim();
          if (title && title !== stemOf(item.path)) change.rename = title;
        }
        change.links = [...card.querySelectorAll("[data-triage-link]:checked")].map(box => box.value);
        change.tasks = [...card.querySelectorAll("[data-triage-task]")].filter(box => box.checked)
          .map(box => box.closest("label").querySelector("[data-triage-task-text]").value.trim()).filter(Boolean);
        return change.move || change.rename || change.links.length || change.tasks.length ? change : null;
      }).filter(Boolean);
    }
    function render({ focus = true } = {}) {
      const busy = state.step === "thinking" || state.step === "applying";
      const body = state.step === "pick" ? pickView() : state.step === "thinking" ? `<p class="ws-triage-wait" role="status">AI 正在阅读 ${state.selected.size} 篇笔记并生成建议…</p>`
        : state.step === "applying" ? `<p class="ws-triage-wait" role="status">正在整理…</p>` : state.step === "review" ? reviewView() : doneView();
      const primary = state.step === "pick" && listing.items.length ? `<button type="submit" class="ws-btn primary" ${state.selected.size ? "" : "disabled"}>生成整理建议</button>`
        : state.step === "review" ? `<button type="submit" class="ws-btn primary">应用所选</button>` : state.step === "done" ? `<button type="submit" class="ws-btn primary">完成</button>` : "";
      const secondary = state.step === "thinking" ? `<button type="button" class="ws-btn" data-triage-cancel>取消</button>`
        : state.step === "review" ? `<button type="button" class="ws-btn" data-triage-back>重新选择</button><button type="button" class="ws-btn" data-triage-cancel>取消</button>`
        : state.step === "pick" ? `<button type="button" class="ws-btn" data-triage-cancel>${listing.items.length ? "取消" : "关闭"}</button>` : "";
      form.innerHTML = `<strong>整理收件箱</strong>${body}
        <p class="module-error" role="alert" ${state.error ? "" : "hidden"}>${esc(state.error)}</p>
        <div class="ws-dialog-actions">${secondary}${primary}</div>`;
      form.setAttribute("aria-busy", String(busy));
      if (focus) (form.querySelector('[type="submit"]') || form.querySelector("[data-triage-cancel]"))?.focus({ preventScroll: true });
    }
    function onChange(event) {
      if (state.step !== "pick") return;
      if (event.target.matches("[data-triage-all]")) {
        state.selected = new Set(event.target.checked ? listing.items.slice(0, MAX).map(item => item.path) : []);
      } else if (event.target.name === "note") {
        if (event.target.checked) state.selected.add(event.target.value); else state.selected.delete(event.target.value);
      } else return;
      const top = form.querySelector(".ws-triage-list")?.scrollTop || 0;
      const focused = event.target.matches("[data-triage-all]") ? "[data-triage-all]" : `[name="note"][value="${CSS.escape(event.target.value)}"]`;
      render({ focus: false });
      const list = form.querySelector(".ws-triage-list"); if (list) list.scrollTop = top;
      form.querySelector(focused)?.focus({ preventScroll: true });
    }
    function onClick(event) {
      if (event.target.closest("[data-triage-cancel]")) { closeDialog(); return; }
      if (event.target.closest("[data-triage-back]")) { state.step = "pick"; state.error = ""; render(); }
    }
    async function onSubmit(event) {
      event.preventDefault();
      if (stale()) return;
      if (state.step === "done") { closeDialog(); return; }
      if (state.step === "pick") {
        if (!state.selected.size) return;
        state.step = "thinking"; state.error = "";
        const requestId = state.requestId = `inbox-triage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        render();
        try {
          const result = await api.workspace.inbox.suggest({ root: origin, paths: listing.items.map(item => item.path).filter(file => state.selected.has(file)), requestId });
          if (stale() || state.requestId !== requestId) return;
          state.suggestions = result.items; state.folders = result.folders; state.step = "review";
        } catch (error) {
          if (stale() || state.requestId !== requestId) return;
          state.step = "pick"; state.error = error?.message || "生成建议失败，请重试";
        }
        state.requestId = "";
        render();
        return;
      }
      if (state.step === "review") {
        const items = selectedChanges();
        if (!items.length) { state.error = "没有选中任何操作。"; render(); return; }
        state.step = "applying"; state.error = ""; current.busy = true; render();
        try {
          await saveActive();
          const result = await api.workspace.inbox.apply({ root: origin, items });
          state.results = result.results; state.step = "done";
        } catch (error) { state.step = "review"; state.error = error?.message || "整理失败，请重试"; }
        current.busy = false;
        if (origin === vaultRoot) {
          const moved = state.results.find(item => item.path === activePath && !item.error);
          if (moved && activePath) {
            activePath = moved.newPath; selectedPath = moved.newPath;
            content = savedContent = await api.workspace.read(activePath).catch(() => content);
          }
          if (state.step === "done") await refreshTree(activePath).catch(() => {});
        }
        if (dialog !== current) return;
        current.remount();
        render();
      }
    }
    current.remount = () => { if (!form?.isConnected) { mount(); if (state.step) render(); } };
    mount();
    render();
  }

  function openPkbSearch(initialQuery = "") {
    if (!api.pkb || syncPaused || vaultSwitching) return;
    closeDialog();
    closePalette();
    paletteOpen = true;
    const origin = vaultRoot;
    root.insertAdjacentHTML("beforeend", `<div class="ws-palette-backdrop"><div class="ws-palette" role="dialog" aria-modal="true" aria-label="全文搜索">
      <input class="ws-palette-input" aria-label="全文搜索关键词" placeholder="输入关键词，按 Enter 搜索正文" />
      <div class="ws-palette-list"><div class="palette-item">本地全文搜索，不发送给 AI。最多显示 100 条；跳过保险库、隐藏目录和超大文件。</div></div>
    </div></div>`);
    const backdrop = root.querySelector(".ws-palette-backdrop");
    const input = backdrop.querySelector(".ws-palette-input");
    const list = backdrop.querySelector(".ws-palette-list");
    let request = 0;
    input.focus();
    input.onkeydown = async (event) => {
      if (event.key !== "Enter") return;
      const query = input.value.trim();
      const current = ++request;
      if (!query) { list.textContent = "请输入关键词"; return; }
      list.textContent = "正在搜索…";
      try {
        await saveActive();
        if (syncPaused || vaultSwitching || origin !== vaultRoot || !backdrop.isConnected) return;
        const results = await api.pkb.search(origin, query);
        if (current !== request || !backdrop.isConnected || origin !== vaultRoot) return;
        list.innerHTML = results.length ? results.map((item) => `<button class="palette-item" data-palette-path="${attr(item.path)}">${esc(item.title)}<small>${esc(item.path)}</small><small>${esc(item.snippet)}</small></button>`).join("") : '<div class="palette-item">未找到匹配内容</div>';
      } catch (error) { if (backdrop.isConnected && current === request) list.textContent = error?.message || "搜索失败"; }
    };
    if (initialQuery.trim()) { input.value = initialQuery; void input.onkeydown({ key: "Enter" }); }
    backdrop.onclick = async (event) => {
      if (event.target === backdrop) { closePalette(); return; }
      const item = event.target.closest("[data-palette-path]");
      if (item && origin === vaultRoot && !syncPaused && !vaultSwitching) {
        closePalette();
        await openFile(item.dataset.palettePath);
      }
    };
  }

  function appearanceStyle(path) {
    return window.DMNoteAppearance.style(flatten(tree).find(node => node.path === path));
  }

  function openAppearance(path) {
    if (syncPaused || vaultSwitching) return;
    const node = flatten(tree).find(item => item.path === path);
    if (!node) return;
    closeDialog();
    closePalette();
    const origin = vaultRoot;
    const draft = window.DMNoteAppearance.get(node);
    const colorField = (field, label, palette) => `<fieldset><legend>${label}</legend><div class="ws-appearance-colors">
      <button type="button" data-appearance-color="" data-color-field="${field}" aria-label="默认${label}" title="默认${label}">↺</button>
      ${palette.map(([color, name]) => `<button type="button" data-appearance-color="${color}" data-color-field="${field}" style="--swatch:${color}" aria-label="${label}：${name}" title="${name}"></button>`).join('')}
      </div><label class="ws-appearance-custom-color">自定义<input type="color" data-color-input="${field}" aria-label="自定义${label}" value="${draft[field] || (field === 'color' ? '#639ce0' : '#e6effb')}"></label></fieldset>`;
    dialog = { kind: 'appearance', returnFocus: document.activeElement };
    root.insertAdjacentHTML('beforeend', `<div class="ws-dialog-backdrop ws-appearance-backdrop">
      <form class="ws-dialog ws-appearance-dialog" role="dialog" aria-modal="true" aria-labelledby="appearance-title">
        <strong id="appearance-title">${node.type === 'folder' ? '文件夹' : '笔记'}颜色和表情</strong>
        <div class="ws-appearance-preview"><span data-appearance-preview-icon aria-hidden="true"></span><span>${esc(node.name)}</span></div>
        <fieldset><legend>外观模板</legend><div class="ws-appearance-templates">${window.DMNoteAppearance.templates.map(item => `<button type="button" data-appearance-template="${item.id}" style="${window.DMNoteAppearance.style({ appearance: item })}"><span aria-hidden="true">${item.emoji}</span>${item.label}</button>`).join('')}</div></fieldset>
        <div class="ws-appearance-color-pair">${colorField('color', '文字颜色', window.DMNoteAppearance.colors)}${colorField('backgroundColor', '背景颜色', window.DMNoteAppearance.backgrounds)}</div>
        <fieldset><legend>Emoji 表情 <span class="ws-appearance-emoji-count">${window.DMNoteAppearance.emojis.length} 个可选</span></legend>
          <div class="ws-appearance-emoji-tools"><select aria-label="表情分类"><option value="all">全部表情</option>${window.DMNoteAppearance.emojiGroups.map(group => `<option value="${group.id}" ${group.id === 'common' ? 'selected' : ''}>${group.label}</option>`).join('')}</select><input type="search" aria-label="搜索表情" placeholder="搜索表情，如 猫、旅行、coffee" autocomplete="off"></div>
          <div class="ws-appearance-emojis" role="group" aria-label="表情选择"></div><div class="ws-appearance-emoji-status" role="status"></div>
          <label class="ws-appearance-custom-emoji">自定义表情<input type="text" aria-label="自定义 emoji" placeholder="输入或粘贴一个 emoji，如 🦋" value="${attr(draft.emoji)}" autocomplete="off"></label></fieldset>
        <p class="ws-appearance-error" role="alert"></p>
        <div class="ws-dialog-actions"><button type="button" class="ws-btn ws-appearance-reset" data-appearance-reset>恢复默认</button><button type="button" class="ws-btn" data-appearance-cancel>取消</button><button type="submit" class="ws-btn primary">保存</button></div>
      </form></div>`);
    const backdrop = root.querySelector('.ws-appearance-backdrop');
    const form = backdrop.querySelector('form');
    const emojiInput = form.querySelector('input[type="text"]');
    const error = form.querySelector('[role="alert"]');
    let saving = false;
    const renderEmojis = () => {
      const query = form.querySelector('input[type="search"]').value;
      const items = window.DMNoteAppearance.searchEmojis(query, form.querySelector('select').value);
      form.querySelector('.ws-appearance-emojis').innerHTML = `<button type="button" data-appearance-emoji="" aria-label="默认图标" title="默认图标" aria-pressed="${!draft.emoji}">↺</button>` +
        items.map(({emoji, label}) => `<button type="button" data-appearance-emoji="${emoji}" aria-label="${attr(label)} ${emoji}" title="${attr(label)}" aria-pressed="${draft.emoji === emoji}">${emoji}</button>`).join('');
      form.querySelector('.ws-appearance-emoji-status').textContent = items.length ? `${items.length} 个表情${query.trim() ? ' · 搜索全部分类' : ''}` : '没有匹配的表情，也可以在下方粘贴自定义 emoji';
      form.querySelector('.ws-appearance-emojis').scrollTop = 0;
    };
    const syncInputs = () => {
      emojiInput.value = draft.emoji;
      form.querySelectorAll('[data-color-input]').forEach(input => {
        const field = input.dataset.colorInput;
        input.value = draft[field] || (field === 'color' ? '#639ce0' : '#e6effb');
      });
    };
    const preview = () => {
      const sample = form.querySelector('.ws-appearance-preview');
      sample.style.setProperty('--note-accent', draft.color || 'var(--ws-text)');
      sample.style.setProperty('--note-bg', draft.backgroundColor || 'var(--ws-panel)');
      const icon = sample.querySelector('[data-appearance-preview-icon]');
      if (draft.emoji) icon.textContent = draft.emoji;
      else icon.innerHTML = treeIcon(node.type);
      form.querySelectorAll('[data-appearance-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.appearanceColor === draft[button.dataset.colorField])));
      form.querySelectorAll('[data-appearance-emoji]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.appearanceEmoji === draft.emoji)));
      form.querySelectorAll('[data-appearance-template]').forEach(button => {
        const item = window.DMNoteAppearance.templates.find(item => item.id === button.dataset.appearanceTemplate);
        button.setAttribute('aria-pressed', String(item.color === draft.color && item.backgroundColor === draft.backgroundColor && item.emoji === draft.emoji));
      });
      error.textContent = '';
    };
    const cancel = () => { if (!saving) closeDialog(); };
    backdrop.onclick = event => {
      event.stopPropagation();
      if (saving) return;
      if (event.target === backdrop || event.target.closest('[data-appearance-cancel]')) { cancel(); return; }
      const color = event.target.closest('[data-appearance-color]');
      const emoji = event.target.closest('[data-appearance-emoji]');
      const template = event.target.closest('[data-appearance-template]');
      if (color) draft[color.dataset.colorField] = color.dataset.appearanceColor;
      if (emoji) draft.emoji = emoji.dataset.appearanceEmoji;
      if (template) Object.assign(draft, window.DMNoteAppearance.normalize(window.DMNoteAppearance.templates.find(item => item.id === template.dataset.appearanceTemplate)));
      if (event.target.closest('[data-appearance-reset]')) {
        draft.color = ''; draft.backgroundColor = ''; draft.emoji = '';
      }
      if (color || emoji || template || event.target.closest('[data-appearance-reset]')) { syncInputs(); preview(); }
    };
    emojiInput.oninput = () => { draft.emoji = emojiInput.value.trim(); preview(); };
    form.querySelectorAll('[data-color-input]').forEach(input => {
      input.oninput = () => { draft[input.dataset.colorInput] = input.value; preview(); };
    });
    form.querySelector('input[type="search"]').oninput = renderEmojis;
    form.querySelector('input[type="search"]').onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
    form.querySelector('select').onchange = renderEmojis;
    backdrop.onkeydown = event => {
      if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
      if (event.key !== 'Tab') return;
      const controls = [...form.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled)')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || syncPaused || vaultSwitching || origin !== vaultRoot) return;
      try {
        const appearance = window.DMNoteAppearance.normalize(draft);
        saving = true;
        form.querySelectorAll('button,input,select').forEach(control => { control.disabled = true; });
        await saveActive();
        if (syncPaused || vaultSwitching || origin !== vaultRoot || !backdrop.isConnected) return;
        await api.workspace.setAppearance(path, appearance, origin);
        if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
        closeDialog();
        await refreshTree(path);
        const row = [...root.querySelectorAll('.tree-row')].find(item => item.dataset.path === path);
        row?.querySelector('[data-action="appearance"]')?.focus();
      } catch (failure) {
        error.textContent = failure?.message || '外观设置保存失败，请重试';
      } finally {
        saving = false;
        form.querySelectorAll('button,input,select').forEach(control => { control.disabled = false; });
      }
    };
    renderEmojis();
    preview();
    form.querySelector('[data-appearance-color][aria-pressed="true"]')?.focus();
    if (!form.contains(document.activeElement)) emojiInput.focus();
  }

  // Row commands shared by the hover buttons, the ··· menu and the right-click menu.
  function runTreeCommand(command, path, type) {
    if (command === "new-file" || command === "new-folder") {
      selectedPath = path;
      openDialog(command === "new-file" ? "file" : "folder", "", "", path);
      return;
    }
    selectedPath = path;
    root.querySelectorAll(".tree-row.active").forEach(row => row.classList.toggle("active", row.dataset.path === path));
    if (command === "appearance") openAppearance(path);
    if (command === "rename") openDialog("rename", path, type);
    if (command === "delete") openDialog("delete", path, type);
  }

  function closeTreeMenu({ restoreFocus = false } = {}) {
    window.removeEventListener("resize", closeTreeMenuOnly);
    root.querySelector(".ws-tree")?.removeEventListener("scroll", closeTreeMenuOnly);
    const menu = root.querySelector(".tree-menu");
    if (!menu) return;
    const row = [...root.querySelectorAll(".tree-row")].find(item => item.dataset.path === menu.dataset.path);
    row?.classList.remove("menu-open");
    const trigger = row?.querySelector('[data-action="tree-more"]');
    trigger?.setAttribute("aria-expanded", "false");
    menu.remove();
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }
  function closeTreeMenuOnly() { closeTreeMenu(); }

  function openTreeMenu(row, anchor, { atPointer = false } = {}) {
    closeTreeMenu();
    const { path, type } = row.dataset;
    const node = flatten(tree).find(item => item.path === path);
    if (!node) return;
    const label = type === "file" ? window.DMNoteFormats.stripExtension(node.name) : node.name;
    const item = (value, icon, text, danger = false) =>
      `<button type="button" role="menuitem" tabindex="-1" class="${danger ? "danger" : ""}" data-action="tree-menu-item" data-value="${value}">${treeIcon(icon)}<span>${text}</span></button>`;
    root.insertAdjacentHTML("beforeend", `<div class="tree-menu" role="menu" aria-label="${attr(label)} 的操作" data-path="${attr(path)}" data-type="${type}">
      ${type === "folder" ? `${item("new-file", "newFile", "新建笔记")}${item("new-folder", "newFolder", "新建子文件夹")}<div class="tree-menu-separator" role="separator"></div>` : ""}
      ${item("appearance", "palette", "颜色和表情")}
      ${item("rename", "edit", "重命名或移动")}
      <div class="tree-menu-separator" role="separator"></div>
      ${item("delete", "trash", "删除", true)}
    </div>`);
    const menu = root.querySelector(".tree-menu");
    row.classList.add("menu-open");
    row.querySelector('[data-action="tree-more"]')?.setAttribute("aria-expanded", "true");
    // Fixed positioning escapes the tree's scroll clipping; keep the menu inside the window.
    const { width, height } = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(atPointer ? anchor.left : anchor.right - width, window.innerWidth - width - 8));
    const below = anchor.bottom + 4;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 4) : below;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    const items = () => [...menu.querySelectorAll('[role="menuitem"]')];
    menu.onkeydown = (event) => {
      const list = items();
      const index = list.indexOf(document.activeElement);
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeTreeMenu({ restoreFocus: true }); }
      else if (event.key === "ArrowDown") { event.preventDefault(); list[(index + 1) % list.length].focus(); }
      else if (event.key === "ArrowUp") { event.preventDefault(); list[(index - 1 + list.length) % list.length].focus(); }
      else if (event.key === "Home") { event.preventDefault(); list[0].focus(); }
      else if (event.key === "End") { event.preventDefault(); list[list.length - 1].focus(); }
      else if (event.key === "Tab") closeTreeMenu();
    };
    window.addEventListener("resize", closeTreeMenuOnly);
    root.querySelector(".ws-tree")?.addEventListener("scroll", closeTreeMenuOnly, { passive: true });
    items()[0]?.focus({ preventScroll: true });
  }

  function openDialog(kind, target = "", targetType = "", parent = selectedFolder()) {
    if (kind === 'rename') parent = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : '';
    dialog = { kind, target, targetType, parent };
    const isDelete = kind === "delete";
    const labels = {
      file: "新建笔记",
      folder: "新建文件夹",
      rename: "重命名或移动",
      delete: "确认删除",
    };
    root.insertAdjacentHTML(
      "beforeend",
      `<div class="ws-dialog-backdrop">
        <div class="ws-dialog" role="dialog" aria-modal="true" aria-label="${labels[kind]}">
          <strong>${labels[kind]}</strong>
          ${["file", "folder", "rename"].includes(kind) ? `<label class="ws-create-location">${kind === 'rename' ? '目标文件夹' : '创建位置'}<select class="ws-parent-select" aria-label="${kind === 'rename' ? '目标文件夹' : '创建位置'}"><option value="">根目录</option>${flatten(tree, "folder").filter(folder => kind !== 'rename' || targetType !== 'folder' || (folder.path !== target && !folder.path.startsWith(target + '/'))).map((folder) => `<option value="${attr(folder.path)}" ${folder.path === parent ? "selected" : ""}>${esc(folder.path)}</option>`).join("")}</select></label>` : ""}
          ${
            isDelete
              ? `<div>将删除「${esc(targetType === "file" ? window.DMNoteFormats.stripExtension(target.split("/").pop()) : target.split("/").pop())}」${targetType === "folder" ? "及其全部子项" : ""}，此操作不可恢复。</div>`
              : `<input class="ws-dialog-input" value="${
                  kind === "rename" ? attr(targetType === "file" ? window.DMNoteFormats.stripExtension(target.split("/").pop()) : target.split("/").pop()) : ""
                }" placeholder="${kind === "folder" ? "文件夹名称" : "笔记名称"}" />${kind === "file" ? aiBrief() : ""}`
          }
          <div class="ws-dialog-actions">
            <button class="ws-btn" data-dialog="cancel">取消</button>
            ${kind === "file" ? markdownButton('data-dialog="confirm-md"') : ""}
            <button class="ws-btn primary" data-dialog="confirm">${isDelete ? "删除" : kind === "file" ? "创建" : "确定"}</button>
          </div>
        </div>
      </div>`,
    );
    const input = root.querySelector(".ws-dialog-input");
    input?.focus();
    input?.select();
    root.querySelector(".ws-dialog-backdrop").onclick = async (event) => {
      const button = event.target.closest("[data-dialog]");
      if (event.target.classList.contains("ws-dialog-backdrop") || button?.dataset.dialog === "cancel") {
        closeDialog();
      }
      if (button?.dataset.dialog === "confirm") await confirmDialog();
      if (button?.dataset.dialog === "confirm-md") await confirmDialog("md");
    };
    if (input) {
      input.onkeydown = async (event) => {
        if (event.key === "Enter") await confirmDialog();
        if (event.key === "Escape") closeDialog();
      };
    }
  }

  function closeDialog() {
    if (dialog?.busy) return;
    dialog?.onClose?.();
    const returnFocus = dialog?.returnFocus;
    root.querySelector(".ws-dialog-backdrop")?.remove();
    dialog = null;
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  async function confirmDialog(noteFormat = "html") {
    if (!dialog || syncPaused || vaultSwitching) return;
    const current = dialog;
    const value = root.querySelector(".ws-dialog-input")?.value.trim();
    const parent = root.querySelector(".ws-parent-select")?.value ?? current.parent;
    const format = noteFormat === "md" ? "md" : "html";
    const brief = current.kind === "file" ? briefOf(root.querySelector(".ws-dialog")) : "";
    if (current.kind !== "delete" && !value) return;
    const origin = vaultRoot;
    closeDialog();
    try {
      await saveActive();
      if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
      let nextPath = null;
      if (current.kind === "file") nextPath = await api.workspace.createFile(parent, value, format);
      if (current.kind === "folder") nextPath = await api.workspace.createFolder(parent, value);
      if (current.kind === "rename") nextPath = await api.workspace.rename(current.target, { name: value, parent });
      if (current.kind === "delete") await api.workspace.remove(current.target);
      if (syncPaused || vaultSwitching || origin !== vaultRoot) return;

      if (current.kind === "file") prepareAiDraft(brief, origin, nextPath);
      if (current.kind === "file" || current.kind === "folder") {
        if (current.kind === "folder") expanded.add(nextPath);
        expandAncestors(nextPath);
        await refreshTree(nextPath);
        if (current.kind === "file") await openFile(nextPath);
      }
      if (current.kind === "rename") {
        if (current.targetType === "folder") {
          expanded = window.DMTreeState.remap(expanded, current.target, nextPath);
          persistExpanded();
        }
        if (activePath === current.target) {
          activePath = nextPath;
          // Moving a note can rewrite its image links (name clashes); reload what is on disk.
          // confirmDialog saved first, so nothing unsaved is replaced.
          if (current.targetType === "file") { content = savedContent = await api.workspace.read(nextPath); }
        }
        if (activePath?.startsWith(`${current.target}/`)) {
          activePath = `${nextPath}${activePath.slice(current.target.length)}`;
        }
        await refreshTree(nextPath);
      }
      if (current.kind === "delete") {
        if (activePath === current.target || activePath?.startsWith(`${current.target}/`)) {
          activePath = null;
          content = "";
          savedContent = "";
        }
        selectedPath = "";
        await refreshTree();
      }
    } catch (error) {
      alert(error?.message || "文件操作失败，请重试");
    }
  }

  function openPalette() {
    if (paletteOpen) return;
    paletteOpen = true;
    paletteQuery = "";
    root.insertAdjacentHTML(
      "beforeend",
      `<div class="ws-palette-backdrop">
        <div class="ws-palette">
          <input class="ws-palette-input" placeholder="快速查找 Markdown 文件" />
          <div class="ws-palette-list"></div>
        </div>
      </div>`,
    );
    renderPalette();
    const input = root.querySelector(".ws-palette-input");
    input.focus();
    input.oninput = () => {
      paletteQuery = input.value;
      renderPalette();
    };
    root.querySelector(".ws-palette-backdrop").onclick = async (event) => {
      if (event.target.classList.contains("ws-palette-backdrop")) closePalette();
      const item = event.target.closest("[data-palette-path]");
      if (item) {
        const path = item.dataset.palettePath;
        closePalette();
        await openFile(path);
      }
    };
  }

  function renderPalette() {
    const q = paletteQuery.trim().toLowerCase();
    const files = flatten(tree, "file")
      .filter((file) => !q || file.path.toLowerCase().includes(q))
      .slice(0, 30);
    root.querySelector(".ws-palette-list").innerHTML = files
      .map(
        (file) => `<button class="palette-item" data-palette-path="${attr(file.path)}">
          ${noteTypeIcon(file.path)}${esc(window.DMNoteFormats.stripExtension(file.name))}<small>${esc(parentPath(file.path) || "根目录")}</small>
        </button>`,
      )
      .join("");
  }

  function closePalette() {
    root.querySelector(".ws-palette-backdrop")?.remove();
    paletteOpen = false;
  }

  window.addEventListener("keydown", async (event) => {
    if (syncPaused || vaultSwitching) { event.preventDefault(); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      await saveActive();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      openPalette();
    }
    if (event.key === "Escape") {
      const treeMenu = root.querySelector(".tree-menu");
      if (treeMenu && !event.target.closest(".tree-menu") && !event.target.closest('[data-action="tree-more"]')) closeTreeMenu();
      const options = root.querySelector(".ws-vault-options[open]");
      if (options) { options.open = false; options.querySelector("summary").focus(); return; }
      if (dialog) closeDialog();
      else if (paletteOpen) closePalette();
      else if (modulesReady && modulesInstance.closeModal()) return;
    }
  });

  window.addEventListener("beforeunload", event => {
    try { noteDetails?.flush(); }
    catch { event.preventDefault(); event.returnValue = ''; return; }
    if (activePath && content !== savedContent) {
      // Electron IPC 无法阻塞 beforeunload，日常编辑已由 650ms 自动保存覆盖。
      void api.workspace.write(activePath, content, savedContent).catch(() => {});
    }
  });

  // 截图「插入当前笔记」：插入到正在编辑的笔记末尾。
  api.onInsertCapture?.(async ({ root: targetRoot, path, name, bytes, text }) => {
    if (syncPaused || vaultSwitching || root.dataset.quitting || noteImageTransfer?.busy) throw new Error("笔记库正在同步、切换或导入图片，请稍后再试。");
    if (section !== "notes" || targetRoot !== vaultRoot || path !== activePath) throw new Error("笔记已切换，请重新打开要插入的笔记。");
    const html = isHtmlActive();
    if (!html && viewMode === "preview") throw new Error("当前为阅读模式，请切换到编辑模式后重试。");
    if (html && !htmlEditor?.managed) throw new Error("当前 HTML 笔记为只读，请先转换为可编辑笔记。");
    const [image] = await api.note.importImages([{ name: name || "screenshot.png", bytes }], path, targetRoot);
    if (path !== activePath || targetRoot !== vaultRoot) throw new Error("笔记已切换，截图图片已保存但没有插入。");
    const existing = html ? "" : markdownEditor ? markdownEditor.text() : root.querySelector(".ws-editor")?.value || "";
    const markdown = window.DMNoteImages.captureMarkdown(image.markdown, text, existing);
    if (html) {
      const base = htmlEditor.text();
      htmlEditor.applyEdit({ base, from: base.length, to: base.length, insert: markdown, removed: "" });
    } else if (markdownEditor) {
      const end = markdownEditor.text().length;
      markdownEditor.insertImageMarkdown(markdown, { from: end, to: end });
    } else {
      const textarea = root.querySelector(".ws-editor");
      if (!textarea) throw new Error("当前笔记不可编辑。");
      const change = window.DMNoteImages.imageInsertion(textarea.value, markdown, { from: textarea.value.length, to: textarea.value.length });
      textarea.setRangeText(change.insert, change.from, change.to, "end");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true };
  });

  // 快速便签中新建、编辑或改名后，完整笔记即时同步对应文件
  api.onWorkspaceChanged?.((change = {}) => {
    if (syncPaused || vaultSwitching) return;
    if (change.tasks) {
      if (modulesInstance && modulesReady) void modulesInstance.reloadSyncedTasks().then(() => {
        if (["tasks", "projects"].includes(section)) renderShell();
      }).catch(() => {});
      return;
    }
    const origin = vaultRoot;
    void (async () => {
      for (const item of change.renames || []) {
        expanded = window.DMTreeState.remap(expanded, item.from, item.to);
      }
      if (change.renames?.length) persistExpanded();
      const rename = change.renames?.find((item) => item.from === activePath);
      if (rename) {
        activePath = rename.to;
        selectedPath = rename.to;
      }
      await refreshTree(activePath);
      if (syncPaused || vaultSwitching || origin !== vaultRoot) return;
      if (activePath && content === savedContent) {
        const target = activePath;
        const nextContent = await api.workspace.read(target);
        if (syncPaused || vaultSwitching || origin !== vaultRoot || activePath !== target || content !== savedContent) return;
        content = nextContent;
        savedContent = content;
        renderShell();
      }
    })();
  });

  api.onState?.((next) => {
    if (section === "ai" && modulesInstance?.syncAiMessages && Array.isArray(next?.aiMessages)) {
      modulesInstance.syncAiMessages(next.aiMessages);
    }
  });

  (async () => {
    const [runtimeVersion, initialMaximized] = await Promise.all([
      api.getAppVersion?.().catch(() => "") || "",
      api.window.isMaximized?.().catch(() => false) || false,
    ]);
    await updateUI.load();
    appVersion = String(runtimeVersion || "");
    maximized = Boolean(initialMaximized);
    api.window.onMaximized?.((next) => {
      maximized = Boolean(next);
      root.classList.toggle("maximized", maximized);
    });
    modulesInstance = window.DMWorkspaceModules?.create(api, {
      esc,
      attr,
      rerender: () => renderShell(),
      updateUI,
      appearance,
      openNote: async (path) => {
        await openFile(path);
        const result = await api.workspace.list();
        tree = result.tree;
        expandAncestors(path);
        await setSection("notes", { preserveNote: true });
      },
    });
    modulesReady = Boolean(modulesInstance);
    await modulesInstance?.loadQuickSync?.().catch(() => {});
    await loadVaults();
    applyTree(await api.workspace.list());
    if (section !== "notes" && modulesInstance) await modulesInstance.loadAll();
    renderShell();
    if (pendingProject) { await setSection("projects"); await modulesInstance.openProject(pendingProject); pendingProject = null; }
  })();

  api.onWorkspaceSection?.((next) => {
    void setSection(next || "notes");
  });
})();
