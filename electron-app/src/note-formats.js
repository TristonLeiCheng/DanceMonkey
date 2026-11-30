// Note file formats shared by the main process and renderer bundles.
// Markdown remains the default; HTML notes are edited with the block editor.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DMNoteFormats = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const FORMATS = Object.freeze({
    md: Object.freeze({ id: 'md', extension: '.md', label: 'Markdown', short: 'MD' }),
    html: Object.freeze({ id: 'html', extension: '.html', label: 'HTML', short: 'HTML' }),
  });
  const NOTE_PATTERN = /\.(md|html)$/i;
  const isNotePath = file => typeof file === 'string' && NOTE_PATTERN.test(file);
  const formatOf = file => {
    const match = typeof file === 'string' && file.match(NOTE_PATTERN);
    return match ? match[1].toLowerCase() : null;
  };
  const isHtmlNote = file => formatOf(file) === 'html';
  const normalizeFormat = value => (value === 'html' ? 'html' : 'md');
  const stripExtension = name => String(name ?? '').replace(NOTE_PATTERN, '');
  // Keep an explicit note extension the user typed; otherwise add the chosen one.
  function withExtension(name, format) {
    const value = String(name ?? '');
    return isNotePath(value) ? value : value + FORMATS[normalizeFormat(format)].extension;
  }
  return { FORMATS, NOTE_PATTERN, isNotePath, formatOf, isHtmlNote, normalizeFormat, stripExtension, withExtension };
});
