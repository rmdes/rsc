import { parentPort, workerData } from 'node:worker_threads'
import { discoverFeed } from './discovery.ts'
import { readProfile } from './hcard.ts'

// Runs in its own thread, started by read-page.ts.
const { job, html, url } = workerData as { job: 'feed' | 'profile'; html: string; url: string }
parentPort?.postMessage(job === 'profile' ? readProfile(html, url) : discoverFeed(html, url))
