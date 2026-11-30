// Copies Excalidraw's fonts into vendor/ so the whiteboard never fetches them
// from a CDN. The drawing bundle points window.EXCALIDRAW_ASSET_PATH here.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = path.join(root, 'node_modules/@excalidraw/excalidraw');
const target = path.join(root, 'vendor/excalidraw');
const { version } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
fs.cpSync(path.join(pkg, 'dist/prod/fonts'), path.join(target, 'fonts'), { recursive: true });
for (const file of ['LICENSE', 'README.md']) if (fs.existsSync(path.join(pkg, file))) fs.copyFileSync(path.join(pkg, file), path.join(target, file === 'README.md' ? 'UPSTREAM-README.md' : file));
fs.writeFileSync(path.join(target, 'VERSION'), `@excalidraw/excalidraw ${version}\n`);
console.log(`Copied Excalidraw ${version} fonts to vendor/excalidraw`);
