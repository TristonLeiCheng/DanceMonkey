// Builds the lazily loaded whiteboard bundle (Excalidraw + React).
// Only the Simplified Chinese UI translation is kept (English is built in);
// the other ~50 locale chunks would add about 2 MB that is never loaded.
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const onlyChinese = {
  name: 'drop-unused-excalidraw-locales',
  setup(context) {
    context.onResolve({ filter: /\/locales\/[a-z]{2,3}-[A-Za-z]{2,4}-[A-Z0-9]+\.js$/ }, args =>
      /zh-CN/.test(args.path) ? undefined : { path: args.path, namespace: 'dropped-locale' });
    context.onLoad({ filter: /.*/, namespace: 'dropped-locale' }, () => ({ contents: 'export default {};', loader: 'js' }));
  },
};
// Excalidraw's stylesheet loads its UI font as ./fonts/...; the bundle CSS lives
// in src/, so point those URLs at the copies in vendor/excalidraw/fonts.
const localFonts = {
  name: 'excalidraw-fonts-from-vendor',
  setup(context) {
    context.onResolve({ filter: /^\.\/fonts\/.+\.woff2$/ }, args => ({ path: `../vendor/excalidraw/${args.path.slice(2)}`, external: true }));
  },
};
const result = await build({
  entryPoints: [path.join(root, 'src/drawing-editor.mjs')],
  outfile: path.join(root, 'src/drawing-editor.bundle.js'),
  bundle: true, format: 'iife', target: 'chrome120', minify: true, conditions: ['production'],
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.IS_PREACT': '"false"' },
  plugins: [onlyChinese, localFonts], logLevel: 'warning', metafile: true,
});
for (const [file, output] of Object.entries(result.metafile.outputs)) console.log(`${path.relative(root, file)}  ${(output.bytes / 1e6).toFixed(2)} MB`);
