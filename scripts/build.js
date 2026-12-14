// Bundles the editor into one self-contained HTML file: dist/plainform-editor.html
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const result = await build({
  entryPoints: [path.join(root, 'src/app.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  loader: { '.yaml': 'text' },
  write: false,
});
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const template = fs.readFileSync(path.join(root, 'src/index.template.html'), 'utf8');
const html = template.replace('/*__BUNDLE__*/', () => js);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/plainform-editor.html'), html);
console.log(`dist/plainform-editor.html  ${(html.length / 1024).toFixed(0)} KB`);
