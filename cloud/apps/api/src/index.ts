import { loadConfig } from './config.js'
import { createServer } from './server.js'

const config = loadConfig()
const server = await createServer(config)

try {
  await server.listen({ host: '0.0.0.0', port: config.port })
} catch (error) {
  server.log.error(error, 'Failed to start Orca Cloud API')
  process.exitCode = 1
}

