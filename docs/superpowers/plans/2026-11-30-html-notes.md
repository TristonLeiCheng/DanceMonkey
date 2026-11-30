# HTML 笔记（拖拽块编辑器）可行性分析与实施计划

日期：2026-11-30 · 状态：已实现（单列布局、默认 MD、使用 TipTap 3.34.0）

## 1. 目标

- 新建笔记时可选择 **Markdown** 或 **HTML** 格式，两种格式在文件树、主页、搜索中并列显示。
- HTML 笔记使用独立的**块编辑器**：通过拖拽插入和调整块，支持段落、H1–H6、列表/任务、引用、代码、分割线、表格和图片。
- MD 笔记继续使用现有 CodeMirror 编辑器，行为不变。
- 两种笔记都支持笔记 AI：围绕正文和选区提问、引用其他笔记、AI 整理或生成内容，预览后写入，可以撤销。

## 2. 可行性结论

**可行，主要工作量在于把系统中写死的 `.md` 假设改为按格式区分，编辑器本身不是难点。**

### 2.1 现状

| 环节 | 现状 | 改动 |
|---|---|---|
| 文件树、读写 | `workspace.js` 的 `safeName`、列表、`read`/`write`、`remove` 只接受 `.md` | 改为允许的笔记扩展名集合 `{.md, .html}` |
| 新建笔记 | `workspace:createNote`、`pkb.createNote`、`safeName` 补 `.md` | 增加 `format` 参数 |
| 文档窗口 | `note-windows.js` 加载 `#document`，另存副本写死 `.md` | 按扩展名加载对应编辑器 |
| 内嵌编辑 | `workspace-app.js` 直接创建 `DMMarkdownEditor` | 增加“编辑器适配层” |
| 笔记 AI | `note-ai.js` 把正文作为 N1 原文发送，系统提示要求输出 Markdown | 发送前把 HTML 转为纯文本或 Markdown；写回时把 Markdown 转为块 |
| AI 引用、对话历史 | `note-references.js`、`ai-note-references.js`、`note-ai-history.js` 用 `.md` 正则校验 | 放开 `.html`，读取时提取文本 |
| 主页、项目 AI | `notes-home.js`、`project-ai.js`（savedNote 校验） | 放开 `.html` |
| GitHub 同步 | `github-sync.js` 的 `EXTENSIONS` 不含 `.html`；“合并”只对 `.md` 提供 | 加入 `.html`；冲突提供“保留本机/远端/两份”，暂不做 HTML 合并 |
| 双链 | `note-inspector.js` 只解析 Markdown 链接 | 解析 HTML 中的 `<a data-note>` 和 `[[...]]` 文本 |
| 图片 | `note-assets.js` 存到 `images/` 并返回 Markdown 片段 | 复用存储逻辑，另外返回相对路径供 `<img>` 使用 |

经 grep 统计，大约 **15 个文件**里有 `.md` 硬编码，都是小范围修改，现有单元测试可以覆盖回归。

### 2.2 编辑器选型

| 方案 | 优点 | 缺点 |
|---|---|---|
| **TipTap 3（ProseMirror）+ 表格/图片扩展 + 拖拽手柄** ✅ 推荐 | 直接以 HTML 作为输入和输出；模式严格，输出可控；表格、图片、任务列表、撤销都现成；可以用现有 esbuild 打成 IIFE，与 CodeMirror 的打包方式一致 | 包体约 300–400 KB；“拖拽块”需要拖拽手柄扩展，加上自己写的块菜单和侧边块库 |
| GrapesJS 等页面搭建器 | 拖拽能力最强 | 面向网页排版，输出自由 HTML/CSS，不适合作为笔记；体积大；难以与 AI 对接 |
| Editor.js | 块式编辑体验好 | 原生格式是 JSON，HTML 需要自行转换；表格和行内格式较弱 |
| 自研 contenteditable | 没有新依赖 | 光标、撤销、粘贴、表格的坑很多，不推荐 |

**拖拽交互（推荐方案）**

1. 左侧**块库面板**：段落、H1–H3（H4–H6 放在下拉中）、列表、任务、引用、代码、表格、图片、分割线。拖到正文中显示插入线，松手后插入。
2. 每个块左侧有 **⋮⋮ 手柄**：拖动调整顺序；点击打开菜单（转换类型、复制、删除、上移/下移）。
3. 在空行输入 `/` 弹出块菜单，作为键盘用户的替代入口和无障碍入口。
4. 图片：从 Finder 或资源管理器拖入，或者粘贴，复用 `note:import-images` 的限额与命名；可以拖动边角调整宽度，宽度存入 `width` 属性。
5. 表格：工具条可增删行列、合并单元格，Tab 在单元格间移动。

### 2.3 文件格式

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="dm-note" content="html/1">
  <meta name="dm-tags" content="项目, 会议">
  <title>笔记标题</title>
  <style>/* 精简阅读样式，用浏览器直接打开也美观 */</style>
</head>
<body><article class="dm-note">…块内容…</article></body>
</html>
```

- 只保存 `<article>` 内由编辑器模式允许的元素；`<head>` 保存元数据，对应 MD 的 YAML。
- 读取时只解析 `article.dm-note`。外部 HTML 文件（没有 `dm-note` 标记）先**只读预览**，用户点“转换为可编辑”后另存为新文件。这样不会悄悄改写用户自己的网页。
- 图片用相对路径 `images/xxx.png`，与 MD 笔记一致，GitHub 同步无需另做处理。

### 2.4 安全（必须项）

渲染进程能直接访问 `window.lumen` 这类特权 API，而且 `index.html` 没有 CSP。HTML 笔记可能来自同步或外部，**必须**做到以下几点：

- 加载时先用 DOMPurify（已有依赖）过滤，再交给 ProseMirror 模式做第二次过滤：去掉 `script`、`iframe`、`on*` 事件属性、`javascript:` 链接和 `style` 中的 `url()`。
- `<img src>` 只允许相对路径，或者 `data:image/*`、`https:`；相对路径改为经由已有的笔记资源加载方式。
- 只读预览放进 `sandbox` iframe（不加 `allow-scripts`）。
- 链接点击统一走 `shell.openExternal` 白名单逻辑，禁止页面内导航（现有 `will-navigate` 已拦截）。
- 新增测试：恶意 HTML 样例（XSS 载荷）读取、编辑、保存后不残留可执行内容。

### 2.5 AI 支持

- **发送**：`note-ai.js` 增加按格式分发。HTML 正文先在主进程用 `htmlparser2`（已有依赖）转为结构化 Markdown，再作为 N1 发送。这样模型输入一致，引用的笔记也同样处理。
- **选区**：编辑器适配层返回选区对应的纯文本，以及 ProseMirror 位置 `{from, to}`。
- **写回**：AI 仍然输出 Markdown，前端用 `marked` 转 HTML，经 DOMPurify 过滤后插入或替换选中的块。“预览写入”显示渲染后的块，确认后作为一次可撤销的事务。
- **AI 整理**：新增快捷指令，例如“整理为标题+要点+表格结构”“提取待办为任务列表”“生成摘要块”，两种格式共用。
- **AI 新建**：新建对话框加入“由 AI 生成”，输入主题和格式后，用生成结果作为初始内容。
- `noteAi:validate` 的冲突检测保持“以磁盘原文比对”，与格式无关。

## 3. 架构改动

```
src/note-formats.js          ← 新增：扩展名 ↔ 格式、标题提取、是否笔记（主进程和渲染端共用）
src/html-note-model.js       ← 新增：文件包装/解析、HTML↔Markdown、过滤（纯函数，可单测）
src/html-editor.mjs          ← 新增：TipTap 编辑器 + 块库 + 拖拽手柄 + / 菜单
src/html-note-document.bundle.js ← esbuild 产物（新增 npm run build:html-editor）
src/html-editor.css
src/note-editor-adapter.js   ← 新增：统一接口 { text(), selection(), applyEdit(), insertImage(), replace(), destroy() }
```

`workspace-app.js` 和 `note-document.mjs` 改为通过 `note-editor-adapter` 按扩展名创建编辑器。现有对 `markdownEditor` 的直接调用（第 553–1250 行一带约 15 处）收敛到这个适配层，**这一步是最主要的重构风险**，需要先补测试再改。

## 4. 分阶段计划

### 阶段 0：准备（0.5 天）
- [x] 确认第 6 节的待定问题
- [x] 验证 TipTap 3 和拖拽手柄扩展的许可证、版本，以及用 esbuild 打成 IIFE 后在 Electron 44 中能否运行（做一个最小原型）

### 阶段 1：格式抽象，不改变行为（1.5 天）
- [x] 新增 `note-formats.js`，替换各处 `.md` 硬编码（workspace、pkb、note-windows、notes-home、note-references、ai-note-references、note-ai-history、project-ai、github-sync）
- [x] 新增 `note-editor-adapter.js`，把 MD 编辑器调用迁移过去
- [x] 全量 `npm test` 和 `test:e2e:notes` 通过，MD 功能没有回归

### 阶段 2：HTML 模型与安全（1.5 天）
- [x] `html-note-model.js`：包装/解析、元数据、HTML→Markdown（供 AI 和搜索）、Markdown→HTML（供写回）
- [x] 两层过滤，加上恶意样例测试
- [x] 识别外部 HTML，提供只读 sandbox 预览

### 阶段 3：块编辑器（3–4 天）
- [x] TipTap 基础：段落、H1–H6、粗/斜/删/行内代码/链接、列表、任务、引用、代码块、分割线
- [x] 表格：插入、增删行列、合并、表头
- [x] 图片：拖入、粘贴、块库插入，复用 `note:import-images`，可调宽度
- [x] 块库侧栏拖入、⋮⋮ 手柄排序、`/` 菜单、块菜单
- [x] 650 ms 自动保存、`Ctrl+S`、外部修改提示、冲突时另存副本，与 MD 行为对齐
- [x] 深浅主题、玻璃/纯色/纸张外观适配

### 阶段 4：接入应用（1.5 天）
- [x] 新建对话框和快捷新建加入格式选择（MD / HTML），记住上次的选择
- [x] 文件树和主页显示格式图标；Ctrl+P 搜索收录 `.html`
- [x] 内嵌编辑与独立窗口都能使用；另存副本保留原扩展名
- [x] 信息面板（元数据）和双链面板支持 HTML

### 阶段 5：AI（1.5 天）
- [x] `note-ai.js` 按格式把正文转换为 Markdown
- [x] 写回：Markdown→块，预览后作为一次可撤销的事务写入
- [x] “AI 整理”快捷指令（两种格式共用）和“AI 新建笔记”
- [x] 项目 AI 的“保存为笔记”可选择格式

### 阶段 6：同步与收尾（1 天）
- [x] `github-sync` 加入 `.html`；冲突对比按文本显示，提供保留本机/远端/两份
- [x] 文件夹同步核对扩展名
- [x] 新增 e2e 脚本 `test/e2e-html-notes.mjs`，覆盖创建、拖拽、表格、图片、AI 写入、重启
- [x] 更新 README 和发布说明

**合计约 10–12 个工作日。**

## 5. 风险

| 风险 | 应对 |
|---|---|
| 重构 `workspace-app.js` 时 MD 编辑功能回归 | 阶段 1 单独提交，先补测试再改 |
| HTML 带来 XSS，可以调用特权 API | 两层过滤、sandbox 预览、恶意样例测试；后续可考虑给 `index.html` 加 CSP |
| AI 写回时 HTML 和 Markdown 转换有损（合并单元格、图片宽度） | 只替换选中的块；未选中的块保持原样 |
| GitHub 同步无法自动合并 HTML | 首版只提供三选一；以后可以做按块合并 |
| 包体积增加 | 独立 bundle，只在打开 HTML 笔记时加载 |

## 6. 待确认

1. HTML 笔记是否需要**自由布局**（多列、并排图文），还是按单列块顺序排列即可？（推荐单列，复杂度低很多）
2. 是否需要 MD ↔ HTML **互相转换**（例如“转换为 HTML 笔记”）？
3. 默认新建格式是否保持为 MD？
4. 是否引入 TipTap 依赖（MIT），还是要求零新依赖？

## 7. 实施记录

- 确认：单列块布局；默认 Markdown；引入 TipTap 3.34.0（MIT，版本固定）。官方拖拽手柄扩展依赖 yjs 协同编辑，改为自研手柄（ProseMirror 原生拖动）。
- 新文件：`src/note-formats.js`、`src/html-note-model.js`、`src/html-editor.mjs`、`src/html-note-document.mjs`、`src/html-editor.css`，打包产物 `src/html-editor.bundle.js`（约 830 KB，按需加载）。
- 未做：MD ↔ HTML 互转；项目 AI「保存为笔记」仍为 Markdown；人物分身导入仍只读 `.md`；系统「打开方式」关联仍只接收 `.md`。
- 测试：`test/html-notes.test.js`（9 项）、`test/e2e-html-notes.mjs`（新建、拖入、表格、`/` 菜单、图片、块移动、AI 写入映射与撤销、元数据、外部 HTML 防护、独立窗口）。
