// Exporting HTML notes for sharing: a single self-contained page (images
// embedded) or a PDF printed from that page with JavaScript disabled.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseDocument, DomUtils } = require('htmlparser2');
const htmlNotes = require('../src/html-note-model');

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp' };
const MAX_IMAGE = 20 * 1024 * 1024, MAX_EXPORT_IMAGES = 200 * 1024 * 1024;

/** Reads a note-relative image inside the vault as a data URL. */
function readNoteImage(workspace, doc, src) {
  const base = fs.realpathSync(workspace.root);
  const image = fs.realpathSync(path.resolve(base, path.dirname(doc), decodeURIComponent(src)));
  if (!image.startsWith(base + path.sep)) throw new Error('图片不在笔记库内');
  const mime = IMAGE_TYPES[path.extname(image).toLowerCase()];
  if (!mime || fs.statSync(image).size > MAX_IMAGE) throw new Error('不支持的图片或超过 20 MB');
  return `data:${mime};base64,${fs.readFileSync(image).toString('base64')}`;
}

/** The note as one page: images embedded, DM markers and YAML metadata removed. */
function standaloneHtml(workspace, doc) {
  if (!/\.html$/i.test(doc)) throw new Error('仅支持导出 HTML 笔记');
  const parsed = htmlNotes.parseFile(workspace.read(doc));
  const body = parseDocument(parsed.body);
  let total = 0;
  for (const image of DomUtils.findAll(node => node.name === 'img', body.children)) {
    const src = image.attribs.src || '';
    if (/^(?:https:\/\/|data:image\/)/i.test(src)) continue;
    try {
      if (/^[a-z][\w+.-]*:/i.test(src)) throw new Error('unsupported');
      const url = readNoteImage(workspace, doc, src);
      total += url.length;
      if (total > MAX_EXPORT_IMAGES) throw new Error('图片合计超过 200 MB，无法导出为单个文件。');
      image.attribs.src = url;
    } catch (error) {
      if (/200 MB/.test(error.message)) throw error;
      delete image.attribs.src; image.attribs.alt = `[图片缺失：${src}]`;
    }
  }
  const title = path.basename(doc).replace(/\.html$/i, '');
  return htmlNotes.composeFile({ title, width: parsed.width, body: DomUtils.getOuterHTML(body.children, { encodeEntities: 'utf8' }), standalone: true });
}

/** Prints the standalone page in a hidden window with JavaScript disabled. */
async function renderPdf(BrowserWindow, page) {
  const temp = path.join(os.tmpdir(), `dm-export-${crypto.randomUUID()}.html`);
  fs.writeFileSync(temp, page, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const win = new BrowserWindow({ show: false, width: 900, height: 1200,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'dm-note-export' } });
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    await win.loadFile(temp);
    return await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
  } finally {
    win.destroy();
    fs.rmSync(temp, { force: true });
  }
}

module.exports = { readNoteImage, standaloneHtml, renderPdf };
