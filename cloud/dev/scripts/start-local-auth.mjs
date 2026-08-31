import { spawn } from 'node:child_process'

const packageManager = process.env.npm_execpath
if (!packageManager) {
  throw new Error('Run local auth through the root package manager script.')
}

const child = spawn(process.execPath, [packageManager, '--filter', '@orca-cloud/auth', 'dev'], {
  env: {
    ...process.env,
    PORT: '8787',
    ORCA_CLOUD_PUBLIC_URL: 'http://127.0.0.1:8787'
  },
  stdio: 'inherit'
})

child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
