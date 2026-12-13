import esbuild from 'esbuild';
import process from 'process';
import { builtinModules } from 'node:module';

const banner = `/*
DeepSeek Scribe — MIT License.
Feature set and UX inspired by Gemini Scribe (MIT, Copyright (c) 2024 Allen Hutchison).
This is an independent implementation for the DeepSeek API; see THIRD-PARTY-NOTICES.md.
*/`;

const prod = process.argv[2] === 'production';

const ctx = await esbuild.context({
  banner: { js: banner },
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian', 'electron',
    '@codemirror/autocomplete', '@codemirror/collab', '@codemirror/commands',
    '@codemirror/language', '@codemirror/lint', '@codemirror/search',
    '@codemirror/state', '@codemirror/view', '@lezer/common', '@lezer/highlight',
    '@lezer/lr', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)
  ],
  format: 'cjs',
  target: 'es2018',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  minify: prod,
});

if (prod) {
  await ctx.rebuild();
  process.exit(0);
} else {
  await ctx.watch();
}
