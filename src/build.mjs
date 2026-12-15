import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')

fs.mkdirSync(DIST, { recursive: true })

// 1. Bundle UI JS into memory and inline with theme-map.css into single-file dist/app.html
const uiResult = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/ui/agy-bridge.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  write: false,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
})

const uiJs = uiResult.outputFiles[0].text
const themeCss = fs.readFileSync(path.join(ROOT, 'src/ui/theme-map.css'), 'utf8')
// Prevent literal </script> inside bundled JS from breaking inline HTML script tag
const safeJs = uiJs.replace(/<\/script/gi, '<\\/script')

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Git Save Point</title>
  <style>${themeCss}</style>
</head>
<body>
  <div id="root"></div>
  <script>${safeJs}</script>
</body>
</html>
`

const appHtmlPath = path.join(DIST, 'app.html')
fs.writeFileSync(appHtmlPath, html, 'utf8')

// 2. Bundle MCP server into dist/mcp-server.mjs (Node ESM, zero runtime node_modules needed)
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/mcp-server.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  outfile: path.join(DIST, 'mcp-server.mjs'),
  banner: {
    js: '// Bundled agy-git-save-point MCP server\n',
  },
  external: [
    '../lib/*',
    './turn-store.cjs',
  ],
})

const serverOutPath = path.join(DIST, 'mcp-server.mjs')
const htmlKB = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)
const serverKB = (fs.statSync(serverOutPath).size / 1024).toFixed(1)
console.log(`Built dist/app.html (${htmlKB} KB) and dist/mcp-server.mjs (${serverKB} KB)`)
