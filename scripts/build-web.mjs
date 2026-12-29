import { mkdir, copyFile, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { buildRuntime } from './runtime.mjs'
import { buildShell } from './shell.mjs'

const output = resolve(process.argv[2] || 'web-dist')
await mkdir(output, { recursive: true })
const files = (await readdir('web')).filter(file => file !== 'sw.js')
for (const file of files) await copyFile(join('web', file), join(output, file))
await buildRuntime(output)
await copyFile('node_modules/fflate/esm/browser.js', join(output, 'vendor/fflate.js'))
await copyFile('node_modules/fflate/LICENSE', join(output, 'vendor/fflate-license.txt'))
await copyFile('LICENSE', join(output, 'license.txt'))
await buildShell(output, 'channel', [...files, 'vendor/fflate.js'])
console.log('Static app built at', output)
