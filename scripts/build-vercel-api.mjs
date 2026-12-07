import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const outDir = path.resolve(process.cwd(), 'api');
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

// Clean any legacy api/index.mjs or api/index.ts so only api/index.cjs exists
for (const oldFile of ['index.mjs', 'index.ts']) {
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
  outfile: 'api/index.cjs',
  logLevel: 'error',
  footer: {
    js: 'if (module.exports && typeof module.exports.default === "function") { var _h = module.exports.default; _h.default = _h; module.exports = _h; }',
  },
});

console.log('Built self-contained Vercel API bundle: api/index.cjs');
