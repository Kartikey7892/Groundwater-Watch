import cron from 'node-cron'
import { processAlerts, type Notifier } from './alerts.js'
import type { Db } from './db.js'
import { runIngest } from './ingest.js'
import type { DataSource } from './sources/types.js'

/** Runs `task` on a cron schedule, skipping a tick if the previous one is still running. */
function schedule(expression: string, name: string, task: () => Promise<unknown>) {
  let running = false
  return cron.schedule(expression, async () => {
    if (running) return
    running = true
    try {
      await task()
    } catch (err) {
      console.error(`[scheduler] ${name} failed:`, err instanceof Error ? err.message : err)
    } finally {
      running = false
    }
  })
}

export function startScheduler(opts: {
  db: Db
  source: DataSource | null
  ingestCron: string
  alertCron: string
  notify: Notifier
}) {
  const tasks: { stop: () => unknown }[] = []
  if (opts.source) {
    const source = opts.source
    tasks.push(
      schedule(opts.ingestCron, 'ingest', async () => {
        const r = await runIngest(opts.db, source)
        console.log(`[scheduler] ingest run ${r.runId}: ${r.inserted} new readings, ${r.skipped} duplicates`)
      }),
    )
  }
  tasks.push(
    schedule(opts.alertCron, 'alerts', async () => {
      const created = await processAlerts(opts.db, opts.notify)
      if (created) console.log(`[scheduler] created ${created} alerts`)
    }),
  )
  return () => tasks.forEach((t) => t.stop())
}
