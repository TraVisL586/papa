import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
const base = 'src/frontend/'
const manifest = JSON.parse(readFileSync(base + 'public/manifest.webmanifest', 'utf8'))
assert.equal(manifest.display, 'standalone')
assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'))
assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512'))
for (const icon of manifest.icons) assert.ok(existsSync(base + 'public' + icon.src))
const html = readFileSync(base + 'index.html', 'utf8')
assert.match(html, /rel="manifest"/)
assert.match(html, /apple-touch-icon/)
console.log('PASS installable manifest, icons and Apple Home Screen metadata')
