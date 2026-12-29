// This app needs the prebuilt browser distribution only. Verify the full npm
// release before reading any file. No package install scripts run.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import { join } from 'node:path'

const version = '3.8.1'
const registry = 'https://registry.npmjs.org/@huggingface/transformers/-/transformers-' + version + '.tgz'
const digest = 'tsTk4zVjImqdqjS8/AOZg2yNLd1z9S5v+7oUPpXaasDRwEDhB+xnglK1k5cad26lL5/ZIaeREgWWy0bs9y9pPA=='
const cache = '.runtime-cache/transformers-' + version + '.tgz'

export const runtime = [
  'vendor/transformers.min.js',
  'vendor/ort-wasm-simd-threaded.jsep.mjs',
  'vendor/ort-wasm-simd-threaded.jsep.wasm'
]

export async function buildRuntime(dest) {
  let bytes, downloaded = false
  try {
    bytes = await readFile(cache)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const response = await fetch(registry)
    if (!response.ok) throw new Error('Could not download Transformers.js from npm (' + response.status + ')')
    bytes = Buffer.from(await response.arrayBuffer())
    downloaded = true
  }
  if (createHash('sha512').update(bytes).digest('base64') !== digest) {
    throw new Error('Transformers.js integrity check failed. Remove ' + cache + ' and retry.')
  }
  if (downloaded) {
    await mkdir('.runtime-cache', { recursive: true })
    await writeFile(cache, bytes)
  }
  await mkdir(join(dest, 'vendor'), { recursive: true })
  const files = runtime.map(file => [file.replace('vendor/', 'dist/'), file])
  files.push(['LICENSE', 'vendor/transformers-license.txt'])
  for (const [src, file] of files) {
    const content = execFileSync('tar', ['-xzOf', '-', 'package/' + src], {
      input: bytes, maxBuffer: 32 * 1024 * 1024
    })
    if (!content.length) throw new Error('Missing runtime asset ' + src)
    await writeFile(join(dest, file), content)
  }
  await copyFile('scripts/licenses/jinja', join(dest, 'vendor/jinja-license.txt'))
}
