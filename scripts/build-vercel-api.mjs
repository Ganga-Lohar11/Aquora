import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const outDir = path.resolve(process.cwd(), 'api');
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

// Clean any legacy files so only api/index.js exists
for (const oldFile of ['index.mjs', 'index.ts', 'index.cjs']) {
  const p = path.join(outDir, oldFile);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

await esbuild.build({
  entryPoints: ['server/vercelEntry.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['node:sqlite'],
  outfile: 'api/index.js',
  logLevel: 'error',
  footer: {
    js: 'if (module.exports && typeof module.exports.default === "function") { var _h = module.exports.default; _h.default = _h; module.exports = _h; }',
  },
});

console.log('Built self-contained Vercel API bundle: api/index.js');
