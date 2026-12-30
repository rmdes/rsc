// The stdio entry. The HTTP one is web/src/routes/mcp/+server.ts, against the
// same buildServer.
//
// stdout belongs to the JSON-RPC stream: never console.log here, and never
// anywhere it imports. Diagnostics go to stderr.
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { loadConfig, buildServer } from './tools.ts'

let cfg
try {
  cfg = loadConfig(process.env)
} catch (err) {
  console.error(`[rsc-mcp] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

serveStdio(() => buildServer(cfg))
