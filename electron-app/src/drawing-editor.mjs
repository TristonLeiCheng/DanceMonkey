// Whiteboard / flowchart editor for HTML notes (Excalidraw in a full-window overlay).
//
// open({ scene, template }) resolves with { scene, svg, alt } when the user saves,
// or null when they cancel. `scene` is Excalidraw JSON kept on the note's
// <figure data-type="drawing">; `svg` is the rendered picture stored in images/.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, exportToSvg, serializeAsJSON, convertToExcalidrawElements, FONT_FAMILY, getTextFromElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

// Fonts come from the app (vendor/excalidraw), never from a CDN.
window.EXCALIDRAW_ASSET_PATH = new URL('vendor/excalidraw/', document.baseURI).href;

const MAX_SCENE = 2 * 1024 * 1024;
const CLEAN = { roughness: 0, fontFamily: FONT_FAMILY.Nunito, strokeWidth: 2 };

/** A small starter flowchart: start → step → decision, with bound arrows. */
function flowchartTemplate() {
  const box = (type, id, x, y, width, height, text, backgroundColor) => ({ type, id, x, y, width, height, ...CLEAN, backgroundColor, fillStyle: 'solid', label: { text, fontFamily: FONT_FAMILY.Nunito, fontSize: 18 } });
  // Explicit points: a zero width would fall back to Excalidraw's 100 px default.
  const arrow = (start, end, x, y, height, text) => ({ type: 'arrow', x, y, points: [[0, 0], [0, height]], ...CLEAN, start: { id: start }, end: { id: end }, ...(text ? { label: { text, fontFamily: FONT_FAMILY.Nunito, fontSize: 16 } } : {}) });
  return convertToExcalidrawElements([
    box('ellipse', 'dm-start', 0, 0, 180, 64, '开始', '#d3f9d8'),
    box('rectangle', 'dm-step', 0, 124, 180, 72, '处理步骤', '#e7f5ff'),
    box('diamond', 'dm-check', -20, 256, 220, 120, '是否通过？', '#fff3bf'),
    box('rectangle', 'dm-done', 0, 476, 180, 64, '结束', '#f1f3f5'),
    arrow('dm-start', 'dm-step', 90, 64, 60),
    arrow('dm-step', 'dm-check', 90, 196, 60),
    arrow('dm-check', 'dm-done', 90, 376, 100, '是'),
  ]);
}

function parseScene(scene) {
  if (!scene) return null;
  try {
    const data = JSON.parse(scene);
    if (!Array.isArray(data.elements)) throw new Error();
    return data;
  } catch { throw new Error('白板数据已损坏，无法打开。可撤销最近的修改，或删除此白板后重新绘制。'); }
}

export function open({ scene = '', template = '', save: persist = async () => {} } = {}) {
  const data = parseScene(scene);
  const initialElements = data ? data.elements : template === 'flowchart' ? flowchartTemplate() : [];
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'dm-drawing-overlay';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', '白板');
    overlay.innerHTML = `<header class="dm-drawing-bar"><strong>${template === 'flowchart' && !data ? '流程图' : '白板'}</strong>
      <span class="dm-drawing-hint">选中图形后按 ⌘/Ctrl + 方向键可快速接出下一个流程节点 · 双击图形输入文字 · 箭头拖到图形上会自动连接</span>
      <span class="dm-drawing-error" role="alert"></span>
      <button type="button" data-drawing-cancel>取消</button><button type="button" class="primary" data-drawing-save>保存到笔记</button></header>
      <div class="dm-drawing-canvas"></div>`;
    document.body.append(overlay);
    const reactRoot = createRoot(overlay.querySelector('.dm-drawing-canvas'));
    let api = null, finished = false, dirty = false, initialVersion = null;
    const finish = value => {
      if (finished) return; finished = true;
      reactRoot.unmount(); overlay.remove(); document.removeEventListener('keydown', guard, true);
      resolve(value);
    };
    const error = text => { overlay.querySelector('.dm-drawing-error').textContent = text; };
    // Keep the note's own shortcuts (⌘S, ⌘Z…) from reaching the editor behind the overlay.
    const guard = event => {
      if (!overlay.contains(event.target)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); }
      event.stopPropagation();
    };
    document.addEventListener('keydown', guard, true);
    async function save() {
      if (!api || finished) return;
      const elements = api.getSceneElements().filter(element => !element.isDeleted);
      if (!elements.length) { error('白板是空的，请先画点内容，或点“取消”。'); return; }
      const appState = api.getAppState(), files = api.getFiles();
      const json = serializeAsJSON(elements, appState, files, 'local');
      if (json.length > MAX_SCENE) { error('白板内容超过 2 MB，请删减后再保存。'); return; }
      overlay.querySelector('[data-drawing-save]').disabled = true;
      try {
        const svg = await exportToSvg({ elements, files,
          appState: { ...appState, exportBackground: true, viewBackgroundColor: '#ffffff', exportWithDarkMode: false, exportEmbedScene: false },
          exportPadding: 24 });
        svg.setAttribute('role', 'img');
        const labels = getTextFromElements(elements).replace(/\s+/g, ' ').trim();
        const result = { scene: json, svg: new XMLSerializer().serializeToString(svg), alt: (labels ? `白板：${labels}` : '白板').slice(0, 300) };
        overlay.querySelector('[data-drawing-save]').textContent = '保存中…';
        await persist(result);
        finish(result);
      } catch (reason) {
        const button = overlay.querySelector('[data-drawing-save]');
        button.disabled = false; button.textContent = '保存到笔记';
        error(`保存失败：${reason?.message || reason}`);
      }
    }
    overlay.querySelector('[data-drawing-save]').onclick = () => void save();
    overlay.querySelector('[data-drawing-cancel]').onclick = () => {
      if (dirty && !confirm('放弃对白板的修改？')) return;
      finish(null);
    };
    reactRoot.render(React.createElement(Excalidraw, {
      langCode: 'zh-CN',
      // Always a white board: what you draw is exactly what is saved into the note.
      theme: 'light',
      initialData: {
        elements: initialElements,
        // Clean style by default (straight lines, Nunito); the style panel can switch to hand-drawn.
        appState: { ...(data?.appState || {}), viewBackgroundColor: '#ffffff',
          currentItemRoughness: data?.appState?.currentItemRoughness ?? 0,
          currentItemFontFamily: data?.appState?.currentItemFontFamily ?? FONT_FAMILY.Nunito,
          currentItemStrokeWidth: data?.appState?.currentItemStrokeWidth ?? 2 },
        files: data?.files || {},
        scrollToContent: true,
      },
      excalidrawAPI: value => { api = value; overlay.dmExcalidraw = value; },
      onChange: elements => {
        const version = elements.reduce((sum, element) => sum + element.version, 0);
        if (initialVersion === null) initialVersion = version; else if (version !== initialVersion) dirty = true;
      },
      UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false, changeViewBackgroundColor: false, clearCanvas: true }, tools: { image: false } },
      autoFocus: true,
    }));
  });
}

window.DMDrawing = { open, flowchartTemplate, convertToExcalidrawElements };
