import { parentPort, workerData } from 'node:worker_threads'
import { readApp } from '../apps/read-app.ts'
import { readEndpoint, readLogin, readResponse } from '../webmentions/read.ts'
import { discoverFeed } from './discovery.ts'
import { readProfile } from './hcard.ts'
import { readCard } from './page-card.ts'

// Runs in its own thread, started by read-page.ts.
const { job, html, url, post, answers } = workerData as { job: 'feed' | 'profile' | 'response' | 'endpoint' | 'card' | 'login' | 'app'; html: string; url: string; post: string; answers: string | null }
const jobs = {
  feed: () => discoverFeed(html, url),
  profile: () => readProfile(html, url),
  response: () => readResponse(html, url, post, answers),
  endpoint: () => readEndpoint(html, url),
  card: () => readCard(html, url),
  login: () => readLogin(html, url),
  app: () => readApp(html, url),
}
parentPort?.postMessage(jobs[job]())
