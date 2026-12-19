import { readFile } from 'node:fs/promises'
import { processAlerts, webhookNotifier } from './alerts.js'
import { loadConfig } from './config.js'
import { createPool, migrate } from './db.js'
import { runIngest, writeBatch } from './ingest.js'
import { parseCsv } from './sources/csv.js'
import { buildStations, syntheticSource } from './sources/synthetic.js'

const USAGE = `Usage:
  npm run migrate                      create or update the database tables
  npm run seed                         load synthetic sample data up to now
  npm run ingest                       fetch new readings since the last run
  npm run import -- <file.csv> [--state "Uttar Pradesh"] [--district Ghaziabad]
  npm run alerts                       turn finished model runs into alerts
  npm run truth                        print the true trend of each synthetic station (m/year) as JSON`

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'truth') {
    console.log(JSON.stringify(Object.fromEntries(buildStations().map((s) => [s.code, Number(s.trend.toFixed(4))]))))
    return
  }
  const config = loadConfig()
  const db = createPool(config.databaseUrl)
  try {
    const ran = await migrate(db)
    if (ran.length) console.log(`Applied migrations: ${ran.join(', ')}`)
    switch (command) {
      case 'migrate':
        break
      case 'seed':
      case 'ingest': {
        const r = await runIngest(db, syntheticSource(config.syntheticStart))
        console.log(`Ingest run ${r.runId}: ${r.inserted} new readings for ${r.stations} stations (${r.skipped} already stored).`)
        break
      }
      case 'import': {
        const file = args[0]
        if (!file) throw new Error('Give the path to a CSV file.')
        const { batch, report } = parseCsv(await readFile(file, 'utf8'), {
          state: flag(args, '--state'),
          district: flag(args, '--district'),
        })
        const run = await db.query<{ id: number }>(`INSERT INTO ingest_runs (source) VALUES ('csv') RETURNING id`)
        const { inserted, skipped } = await writeBatch(db, batch, 'csv')
        await db.query(
          `UPDATE ingest_runs SET status = 'success', finished_at = now(), rows_inserted = $2, rows_skipped = $3 WHERE id = $1`,
          [run.rows[0].id, inserted, skipped],
        )
        console.log(JSON.stringify({ ...report, stations: batch.stations.length, inserted, duplicates: skipped }, null, 2))
        break
      }
      case 'alerts':
        console.log(`Created ${await processAlerts(db, webhookNotifier(config.alertWebhookUrl))} alerts.`)
        break
      default:
        console.log(USAGE)
        process.exitCode = command ? 1 : 0
    }
  } finally {
    await db.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
