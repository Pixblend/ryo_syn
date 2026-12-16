// Builds ryo_syn.html — the whole app in ONE self-contained file (all modules inlined; three.js still
// comes from the CDN through the import map). Download it from GitHub and double-click: no server needed.
//   npm install && npm run build
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const res = await build({
  entryPoints: ['src/main.js'], bundle: true, format: 'esm', write: false, target: 'es2020',
  external: ['three', 'three/addons/*'], legalComments: 'none', logLevel: 'warning',
});
const code = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const tag = '<script type="module" src="./src/main.js"></script>';
const html = readFileSync('index.html', 'utf8');
if (!html.includes(tag)) throw new Error('entry <script> tag not found in index.html');
writeFileSync('ryo_syn.html', html.replace(tag, () => `<!-- standalone build of src/ — regenerate with: npm run build -->\n<script type="module">\n${code}</script>`));
console.log(`ryo_syn.html  ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB of inlined modules`);
