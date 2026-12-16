const fs = require('fs');
const path = require('path');

const serverRoot = path.resolve(__dirname, '..');
const srcKnowledge = path.join(serverRoot, 'src', 'knowledge');
const distKnowledge = path.join(serverRoot, 'dist', 'knowledge');
const srcIndex = path.join(serverRoot, 'src', 'knowledge-index.json');
const distIndex = path.join(serverRoot, 'dist', 'knowledge-index.json');

if (fs.existsSync(srcKnowledge)) {
  fs.cpSync(srcKnowledge, distKnowledge, { recursive: true });
}
if (fs.existsSync(srcIndex)) {
  fs.copyFileSync(srcIndex, distIndex);
}
console.log('[build] Copied RAG knowledge assets into dist/');
