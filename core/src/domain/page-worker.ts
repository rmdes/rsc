import { parentPort, workerData } from 'node:worker_threads'
import { discoverFeed } from './discovery.ts'

// Runs in its own thread, started by read-page.ts.
const { html, url } = workerData as { html: string; url: string }
parentPort?.postMessage(discoverFeed(html, url))
