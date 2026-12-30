const fs = require("node:fs");
const path = require("node:path");
const { BrowserWindow, screen, dialog, shell } = require("electron");
const { pathToFileURL } = require("node:url");
const {
  captureDisplayImage,
  copyImageToClipboard,
  cropImage,
  loadNativeImage,
  savePngAndClipboardFast,
  saveScreenshotAsNote,
  saveEditedPng,
  toFileUrl,
  watermarkMeta,
} = require("./screenshot");

function createScreenshotController({
  getNotesRoot,
  aiService,
  store,
  getOverlay,
  getWorkspaceWindow,
  getPetWindow,
  getDocumentWindows = () => [],
  onFailure = () => {},
  openWorkspace,
  applyShell,
  ocr = null,
  getInsertTarget = () => null,
  insertIntoNote = null,
}) {
  let regionWindow = null;
  let choiceWindow = null;
  let editorWindow = null;
  let resultWindow = null;
  let currentImagePath = "";
  let pendingRegion = null;
  let lastCaptureMode = "quick";
  let pendingWrites = 0;

  async function saveCapturedImage(image, prefix) {
    const root = getNotesRoot();
    pendingWrites += 1;
    try { return await savePngAndClipboardFast(image, root, prefix); }
    finally { pendingWrites -= 1; }
  }

  function uiUrl(fileName) {
    const filePath = path.join(__dirname, "ui", fileName);
    return pathToFileURL(filePath).href;
  }

  function localUiPrefs() {
    return {
      preload: path.join(__dirname, "ui-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // 本地截图 UI 需要加载 file:// 图片预览，关闭同源限制
      webSecurity: false,
    };
  }

  function hideAppWindows() {
    const hidden = [];
    const overlay = getOverlay?.();
    const workspace = getWorkspaceWindow?.();
    for (const win of [overlay, workspace, getPetWindow?.(), ...getDocumentWindows(), resultWindow, choiceWindow, editorWindow]) {
      if (win && !win.isDestroyed() && win.isVisible()) {
        win.hide();
        hidden.push(win);
      }
    }
    return hidden;
  }

  function restoreWindows(hidden) {
    for (const win of hidden) {
      if (win && !win.isDestroyed()) {
        if (win === getPetWindow?.()) win.showInactive();
        else win.show();
      }
    }
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function destroyWin(win) {
    if (win && !win.isDestroyed()) {
      win.hide();
      win.destroy();
    }
  }

  function closeChoiceWindow() {
    destroyWin(choiceWindow);
    choiceWindow = null;
  }

  function closeEditorWindow() {
    destroyWin(editorWindow);
    editorWindow = null;
  }

  function closeResultWindow() {
    destroyWin(resultWindow);
    resultWindow = null;
  }

  function openChoiceWindow(imagePath, mode = "quick") {
    closeChoiceWindow();
    currentImagePath = imagePath;
    lastCaptureMode = mode;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = 380;
    const height = 440;
    choiceWindow = new BrowserWindow({
      width,
      height,
      x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
      y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
      frame: false,
      transparent: true,
      show: false,
      alwaysOnTop: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      skipTaskbar: false,
      webPreferences: localUiPrefs(),
    });
    choiceWindow.loadURL(uiUrl("screenshot-choice.html"));
    choiceWindow.once("ready-to-show", () => {
      if (!choiceWindow || choiceWindow.isDestroyed()) return;
      choiceWindow.show();
      choiceWindow.focus();
      choiceWindow.webContents.send("screenshot-choice:init", {
        imagePath,
        fileUrl: toFileUrl(imagePath),
        fileName: path.basename(imagePath),
        mode,
      });
    });
    choiceWindow.on("closed", () => {
      choiceWindow = null;
    });
  }

  function openEditorWindow(imagePath) {
    closeChoiceWindow();
    closeEditorWindow();
    currentImagePath = imagePath;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(1100, display.workArea.width - 24);
    const height = Math.min(780, display.workArea.height - 24);
    editorWindow = new BrowserWindow({
      width,
      height,
      minWidth: 720,
      minHeight: 520,
      x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
      y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
      frame: false,
      transparent: true,
      show: false,
      alwaysOnTop: true,
      resizable: true,
      webPreferences: localUiPrefs(),
    });
    editorWindow.loadURL(uiUrl("screenshot-editor.html"));
    editorWindow.once("ready-to-show", () => {
      if (!editorWindow || editorWindow.isDestroyed()) return;
      editorWindow.show();
      editorWindow.focus();
      editorWindow.webContents.send("screenshot-editor:init", {
        imagePath,
        fileUrl: toFileUrl(imagePath),
        fileName: path.basename(imagePath),
        watermark: watermarkMeta(),
      });
    });
    editorWindow.on("closed", () => {
      editorWindow = null;
    });
  }

  function openResultWindow(imagePath, { autoAnalyze = false } = {}) {
    closeResultWindow();
    currentImagePath = imagePath;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(720, display.workArea.width - 40);
    const height = Math.min(640, display.workArea.height - 40);
    resultWindow = new BrowserWindow({
      width,
      height,
      minWidth: 420,
      minHeight: 360,
      frame: false,
      transparent: true,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      resizable: true,
      webPreferences: localUiPrefs(),
    });
    resultWindow.loadURL(uiUrl("screenshot-result.html"));
    resultWindow.once("ready-to-show", () => {
      if (!resultWindow || resultWindow.isDestroyed()) return;
      resultWindow.show();
      resultWindow.focus();
      resultWindow.webContents.send("screenshot-result:init", {
        imagePath,
        fileUrl: toFileUrl(imagePath),
        fileName: path.basename(imagePath),
        autoAnalyze,
      });
    });
    resultWindow.on("closed", () => {
      resultWindow = null;
    });
  }

  async function captureQuick() {
    lastCaptureMode = "quick";
    const hidden = hideAppWindows();
    try {
      await delay(40);
      const { image } = await captureDisplayImage();
      const filePath = await saveCapturedImage(image, "DM");
      restoreWindows(hidden);
      openChoiceWindow(filePath, "quick");
      return { success: true, path: filePath };
    } catch (error) {
      restoreWindows(hidden);
      return { success: false, error: error?.message || "截屏失败", code: error?.code };
    }
  }

  async function beginRegionCapture() {
    if (regionWindow && !regionWindow.isDestroyed()) {
      regionWindow.focus();
      return { success: true };
    }

    lastCaptureMode = "region";
    const hidden = hideAppWindows();
    try {
      await delay(40);
      const { image, display, scale } = await captureDisplayImage();
      // JPEG 预览比 PNG dataURL 小得多，显著加快框选窗打开
      const previewJpeg = image.toJPEG(72);
      pendingRegion = { image, display, scale, hidden };

      regionWindow = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        transparent: false,
        resizable: false,
        movable: false,
        fullscreen: false,
        simpleFullscreen: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        show: false,
        webPreferences: localUiPrefs(),
      });
      regionWindow.setMenuBarVisibility(false);
      regionWindow.loadURL(uiUrl("region-capture.html"));
      regionWindow.once("ready-to-show", () => {
        if (!regionWindow || regionWindow.isDestroyed()) return;
        regionWindow.setBounds(display.bounds);
        regionWindow.show();
        regionWindow.focus();
        regionWindow.webContents.send("region:image", {
          jpeg: previewJpeg,
          mime: "image/jpeg",
        });
      });
      regionWindow.on("closed", () => {
        regionWindow = null;
        if (pendingRegion?.hidden) restoreWindows(pendingRegion.hidden);
        pendingRegion = null;
      });
      return { success: true };
    } catch (error) {
      restoreWindows(hidden);
      pendingRegion = null;
      return { success: false, error: error?.message || "框选截屏失败", code: error?.code };
    }
  }

  async function finishRegionCapture(payload = {}) {
    const action = payload.action || "cancel";
    const rect = payload.rect;
    const context = pendingRegion;
    const win = regionWindow;
    pendingRegion = null;
    regionWindow = null;

    destroyWin(win);

    if (!context) return;
    restoreWindows(context.hidden);

    if (action === "cancel" || !rect) return;

    try {
      const cropped = cropImage(context.image, rect, context.scale);
      const filePath = await saveCapturedImage(cropped, "DM_region");
      if (action === "ai") openResultWindow(filePath, { autoAnalyze: true });
      else if (action === "edit") openEditorWindow(filePath);
      else openChoiceWindow(filePath, "region");
    } catch (error) {
      await reportFailure({ error: error.message || "截图裁剪失败" });
    }
  }

  async function handleChoice(action) {
    const imagePath = currentImagePath;
    closeChoiceWindow();
    if (action === "edit" && imagePath) {
      openEditorWindow(imagePath);
      return { success: true };
    }
    if (action === "continue") {
      if (lastCaptureMode === "region") return capture(beginRegionCapture);
      return capture(captureQuick);
    }
    return { success: true };
  }

  async function copyCurrent() {
    try {
      const image = loadNativeImage(currentImagePath);
      await copyImageToClipboard(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error?.message || "复制失败" };
    }
  }

  async function saveCurrentNote() {
    try {
      const result = saveScreenshotAsNote(currentImagePath, getNotesRoot());
      openWorkspace?.("notes");
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error?.message || "保存笔记失败" };
    }
  }

  async function saveEditorImage(payload = {}) {
    pendingWrites += 1;
    try {
      const filePath = await saveEditedPng(payload.dataUrl, getNotesRoot(), "DM_edit");
      currentImagePath = filePath;
      return {
        success: true,
        imagePath: filePath,
        fileUrl: toFileUrl(filePath),
        fileName: path.basename(filePath),
      };
    } catch (error) {
      return { success: false, error: error?.message || "保存失败" };
    } finally {
      pendingWrites -= 1;
    }
  }

  async function copyEditorImage(payload = {}) {
    try {
      const raw = String(payload.dataUrl || "");
      const base64 = raw.includes(",") ? raw.split(",")[1] : raw;
      const image = require("electron").nativeImage.createFromBuffer(Buffer.from(base64, "base64"));
      if (image.isEmpty()) throw new Error("图片无效");
      await copyImageToClipboard(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error?.message || "复制失败" };
    }
  }

  // ---------- Local OCR and inserting into the current note ----------
  let recognized = { path: '', text: '' };
  async function recognizeCurrent() {
    try {
      if (!ocr?.supported) throw new Error('当前系统不支持本机文字识别。');
      if (recognized.path !== currentImagePath) recognized = { path: currentImagePath, text: await ocr.recognize(currentImagePath) };
      return { success: true, text: recognized.text };
    } catch (error) {
      return { success: false, error: error?.message || '文字识别失败' };
    }
  }
  function insertTarget() {
    const target = getInsertTarget();
    return target ? { title: target.title, path: target.path, ocr: Boolean(ocr?.supported) } : { title: '', path: '', ocr: Boolean(ocr?.supported) };
  }
  async function insertCurrent({ withText = true } = {}) {
    try {
      if (!insertIntoNote) throw new Error('当前版本不支持插入笔记。');
      const imagePath = currentImagePath;
      if (!imagePath || !fs.existsSync(imagePath)) throw new Error('截图文件不存在。');
      let text = '', ocrError = '';
      if (withText && ocr?.supported) {
        const result = await recognizeCurrent();
        if (result.success) text = result.text; else ocrError = result.error;
      }
      const bytes = new Uint8Array(fs.readFileSync(imagePath));
      const reply = await insertIntoNote({ bytes, text, name: path.basename(imagePath) });
      return { success: true, title: reply.title, path: reply.path, withText: Boolean(text), ocrError };
    } catch (error) {
      return { success: false, error: error?.message || '插入笔记失败' };
    }
  }

  async function analyzeCurrent() {
    try {
      const text = await aiService.analyzeImage({ imagePath: currentImagePath });
      return { success: true, text, html: markdownToSafeHtml(text) };
    } catch (error) {
      return { success: false, error: error?.message || "AI 分析失败" };
    }
  }

  function markdownToSafeHtml(markdown) {
    try {
      const { marked } = require("marked");
      return String(marked.parse(String(markdown || ""), { async: false }));
    } catch {
      const escaped = String(markdown || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return `<pre style="white-space:pre-wrap;font:inherit;margin:0">${escaped}</pre>`;
    }
  }

  function continueWithAnalysis(markdown) {
    const analysis = String(markdown || "").trim();
    if (!analysis) return;
    const current = store.get();
    const nextMessages = [
      ...(current.aiMessages || []),
      {
        role: "assistant",
        content: `【截图分析结果】\n\n${analysis}`,
      },
    ];
    const next = store.set({ aiMessages: nextMessages });
    closeResultWindow();
    closeEditorWindow();
    applyShell?.("panel");
    const overlay = getOverlay?.();
    const workspace = getWorkspaceWindow?.();
    for (const win of [overlay, workspace]) {
      if (win && !win.isDestroyed()) {
        win.webContents.send("store:updated", next);
      }
    }
    if (overlay && !overlay.isDestroyed()) {
      overlay.show();
      overlay.focus();
      overlay.webContents.send("screenshot:follow-up");
    }
  }

  function getWatermarkMeta() {
    return watermarkMeta();
  }

  let pendingCaptures = 0, reportingError = false;
  async function reportFailure(result) {
    console.error('[screenshot]', result.error);
    onFailure(result);
    if (reportingError || !dialog?.showMessageBox) return;
    reportingError = true;
    try {
      const permission = result.code === 'SCREEN_PERMISSION';
      const answer = await dialog.showMessageBox({ type: 'warning', title: '无法截图', message: '截图未完成', detail: result.error,
        buttons: permission ? ['打开系统设置', '关闭'] : ['关闭'], defaultId: 0, cancelId: permission ? 1 : 0 });
      if (permission && answer.response === 0) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    } finally { reportingError = false; }
  }
  const capture = async operation => {
    if (pendingCaptures) return { success: false, error: '正在截图，请稍候。' };
    pendingCaptures += 1;
    let result;
    try { getNotesRoot(); result = await operation(); }
    catch (error) { result = { success: false, error: error.message, code: error.code }; }
    finally { pendingCaptures -= 1; }
    if (!result.success) await reportFailure(result);
    return result;
  };

  return {
    get writing() { return pendingWrites > 0; },
    get busy() { return pendingCaptures > 0 || pendingWrites > 0 || Boolean(pendingRegion) || [regionWindow, choiceWindow, editorWindow, resultWindow].some((win) => win && !win.isDestroyed()); },
    captureQuick: () => capture(captureQuick),
    beginRegionCapture: () => capture(beginRegionCapture),
    finishRegionCapture,
    handleChoice,
    openEditorWindow,
    copyCurrent,
    saveCurrentNote,
    saveEditorImage,
    copyEditorImage,
    analyzeCurrent,
    recognizeCurrent,
    insertTarget,
    insertCurrent,
    continueWithAnalysis,
    closeResultWindow,
    closeChoiceWindow,
    closeEditorWindow,
    getWatermarkMeta,
  };
}

module.exports = { createScreenshotController };
