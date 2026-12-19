import { webhookNotifier } from './alerts.js'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createPool, migrate } from './db.js'
import { startScheduler } from './scheduler.js'
import { syntheticSource } from './sources/synthetic.js'

const config = loadConfig()
const db = createPool(config.databaseUrl)
await migrate(db)

const source = config.ingestSource === 'synthetic' ? syntheticSource(config.syntheticStart) : null
const notify = webhookNotifier(config.alertWebhookUrl)
const app = createApp({ db, source, adminToken: config.adminToken, notify, webDist: config.webDist })

const server = app.listen(config.port, () => console.log(`Groundwater Watch API on http://localhost:${config.port}`))
const stop = config.enableScheduler
  ? startScheduler({ db, source, ingestCron: config.ingestCron, alertCron: config.alertCron, notify })
  : () => {}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stop()
    server.close(() => db.end().then(() => process.exit(0)))
  })
}
