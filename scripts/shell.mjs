import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runtime } from './runtime.mjs'

export async function buildShell(dest, app, files) {
  const template = await readFile('web/sw.js', 'utf8')
  const assets = files.filter(file => file !== 'sw.js').sort()
  async function fingerprint(paths) {
    const hash = createHash('sha256').update(template)
    for (const file of paths) hash.update(file).update(await readFile(join(dest, file)))
    return hash.digest('hex').slice(0, 16)
  }
  const code = template
    .replace('__APP__', app)
    .replace('__SHELL_ID__', await fingerprint(assets))
    .replace('__RUNTIME_ID__', await fingerprint(runtime))
    .replace('__SHELL_FILES__', JSON.stringify(assets))
    .replace('__RUNTIME_FILES__', JSON.stringify(runtime))
  await writeFile(join(dest, 'sw.js'), code)
}
