import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

export type Db = pg.Pool

// Return DATE columns as 'YYYY-MM-DD' strings instead of local-midnight Date objects,
// which would otherwise shift by the server's time zone.
pg.types.setTypeParser(1082, (value: string) => value)

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10 })
}

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url)

export async function migrate(db: Db): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  const applied = new Set(
    (await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
  )
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()
  const ran: string[] = []
  for (const file of files) {
    if (applied.has(file)) continue
    const sql = await readFile(new URL(file, MIGRATIONS_DIR), 'utf8')
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
      await client.query('COMMIT')
      ran.push(file)
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  }
  return ran
}
