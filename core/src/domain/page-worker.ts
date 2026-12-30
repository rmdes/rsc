import { parentPort, workerData } from 'node:worker_threads'
import { readEndpoint, readLogin, readResponse } from '../webmentions/read.ts'
import { discoverFeed } from './discovery.ts'
import { readProfile } from './hcard.ts'

// Runs in its own thread, started by read-page.ts.
const { job, html, url, post } = workerData as { job: 'feed' | 'profile' | 'response' | 'endpoint' | 'login'; html: string; url: string; post: string }
const jobs = {
  feed: () => discoverFeed(html, url),
  profile: () => readProfile(html, url),
  response: () => readResponse(html, url, post),
  endpoint: () => readEndpoint(html, url),
  login: () => readLogin(html, url),
}
parentPort?.postMessage(jobs[job]())
