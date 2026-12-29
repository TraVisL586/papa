import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc')
const copySkillsScript = path.join(rootDir, 'scripts', 'copy-build-skills.mjs')
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js')

// Build backend once before launching watchers so fresh checkouts start cleanly.
const initialBuild = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.backend.json'], {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env },
})
if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1)
}
const copySkills = spawnSync(process.execPath, [copySkillsScript], {
  cwd: rootDir,
  stdio: 'inherit',
  env: { ...process.env },
})
if (copySkills.status !== 0) {
  process.exit(copySkills.status ?? 1)
}

const children = []

function launch(label, args) {
  const child = spawn(process.execPath, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env: { ...process.env },
  })
  children.push(child)
  child.on('exit', (code, signal) => {
    if (!signal && code !== 0) {
      console.error(`[dev:${label}] exited with code ${code}`)
    }
  })
  return child
}

const shutdown = () => {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM')
  }
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

launch('tsc', [tscBin, '-p', 'tsconfig.backend.json', '--watch', '--preserveWatchOutput'])
launch('backend', ['--watch', '--env-file-if-exists=.env', 'dist/backend/server.js'])
launch('vite', [viteBin])
