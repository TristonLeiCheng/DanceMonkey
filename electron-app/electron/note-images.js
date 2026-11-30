// Local image references inside notes: Markdown images, HTML <img> (including
// whiteboard figures). Used to carry images along when a note moves folders and
// to find images that no note references any more.
const fs = require('node:fs');
const path = require('node:path');

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const MARKDOWN_IMAGE = /(!\[[^\]\n]*\]\(\s*)(<[^>\n]+>|[^)\s]+)((?:\s+"[^"\n]*")?\s*\))/g;
const HTML_IMAGE = /(<img\b[^>]*?\ssrc\s*=\s*)("[^"]*"|'[^']*')/gi;

function decode(value) { try { return decodeURIComponent(value); } catch { return value; } }
/** Normalized local path of a raw reference, or null for URLs, data URIs, anchors and non-images. */
function localPath(raw) {
  const value = raw.replace(/^<|>$/g, '').trim().replace(/[?#].*$/, '');
  if (!value || /^[a-z][\w+.-]*:/i.test(value) || value.startsWith('/') || value.startsWith('\\')) return null;
  const normalized = decode(value).replaceAll('\\', '/');
  return IMAGE_FILE.test(normalized) ? normalized : null;
}

/** Every local image reference: { raw, path } (raw is the text as written). */
function imageReferences(text) {
  const refs = [];
  for (const match of String(text).matchAll(MARKDOWN_IMAGE)) { const local = localPath(match[2]); if (local) refs.push({ raw: match[2], path: local }); }
  for (const match of String(text).matchAll(HTML_IMAGE)) { const raw = match[2].slice(1, -1); const local = localPath(raw); if (local) refs.push({ raw, path: local }); }
  return refs;
}

/** Rewrites references whose normalized path is in `renames` (old path → new path). */
function rewriteReferences(text, renames) {
  if (!renames.size) return text;
  const replace = raw => {
    const local = localPath(raw), next = local && renames.get(local);
    if (!next) return raw;
    const encoded = next.split('/').map(part => /[\s()<>"']/.test(part) ? encodeURIComponent(part) : part).join('/');
    return raw.startsWith('<') ? `<${next}>` : encoded;
  };
  return String(text)
    .replace(MARKDOWN_IMAGE, (_, open, raw, close) => open + replace(raw) + close)
    .replace(HTML_IMAGE, (_, open, quoted) => open + quoted[0] + replace(quoted.slice(1, -1)) + quoted[0]);
}

const sameBytes = (a, b) => { try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; } };
function freeName(file) {
  const parsed = path.parse(file);
  for (let index = 2; ; index++) {
    const candidate = path.join(parsed.dir, `${parsed.name}-${index}${parsed.ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Plans moving a note's images from `fromDir` to `toDir`. Only references inside
 * the note's own folder tree (no "..") move; images another note in the source
 * folder still uses are copied instead. Name clashes with different content get a
 * new name and a matching reference rewrite.
 */
function planImageMove({ root, notePath, fromDir, toDir, isNote, readNote }) {
  if (fromDir === toDir) return null;
  const refs = imageReferences(readNote(notePath)).filter(ref => !ref.path.split('/').includes('..'));
  if (!refs.length) return null;
  const inside = file => file === root || file.startsWith(root + path.sep);
  const shared = new Set();
  for (const entry of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const other = path.join(fromDir, entry.name);
    if (!entry.isFile() || other === notePath || !isNote(entry.name)) continue;
    try { for (const ref of imageReferences(readNote(other))) shared.add(path.resolve(fromDir, ref.path)); } catch {}
  }
  const ops = [], renames = new Map(), seen = new Set();
  for (const ref of refs) {
    if (seen.has(ref.path)) continue;
    seen.add(ref.path);
    const from = path.resolve(fromDir, ref.path);
    let to = path.resolve(toDir, ref.path);
    if (!inside(from) || !inside(to)) continue;
    let stat;
    try { stat = fs.lstatSync(from); } catch { continue; } // Already broken: leave as is.
    if (!stat.isFile()) continue;
    let reuse = false;
    if (fs.existsSync(to)) {
      if (sameBytes(from, to)) reuse = true;
      else { to = freeName(to); renames.set(ref.path, path.relative(toDir, to).replaceAll('\\', '/')); }
    }
    ops.push({ from, to, keep: shared.has(from), reuse });
  }
  return ops.length ? { ops, renames } : null;
}

module.exports = { IMAGE_FILE, imageReferences, rewriteReferences, planImageMove, localPath };
