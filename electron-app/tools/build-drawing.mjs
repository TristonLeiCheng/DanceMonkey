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
const result = await build({
  entryPoints: [path.join(root, 'src/drawing-editor.mjs')],
  outfile: path.join(root, 'src/drawing-editor.bundle.js'),
  bundle: true, format: 'iife', target: 'chrome120', minify: true, conditions: ['production'],
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.IS_PREACT': '"false"' },
  loader: { '.woff2': 'empty' }, plugins: [onlyChinese], logLevel: 'warning', metafile: true,
});
for (const [file, output] of Object.entries(result.metafile.outputs)) console.log(`${path.relative(root, file)}  ${(output.bytes / 1e6).toFixed(2)} MB`);
