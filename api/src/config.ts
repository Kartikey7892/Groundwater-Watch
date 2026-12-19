export interface Config {
  databaseUrl: string
  port: number
  ingestSource: 'synthetic' | 'none'
  ingestCron: string
  alertCron: string
  enableScheduler: boolean
  adminToken: string
  alertWebhookUrl: string
  webDist: string
  syntheticStart: string
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgresql://gw:gw@localhost:5432/groundwater',
    port: Number(env.PORT ?? 8080),
    ingestSource: env.INGEST_SOURCE === 'none' ? 'none' : 'synthetic',
    ingestCron: env.INGEST_CRON ?? '5 * * * *',
    alertCron: env.ALERT_CRON ?? '* * * * *',
    enableScheduler: (env.ENABLE_SCHEDULER ?? 'true') === 'true',
    adminToken: env.ADMIN_TOKEN ?? '',
    alertWebhookUrl: env.ALERT_WEBHOOK_URL ?? '',
    webDist: env.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
    syntheticStart: env.SYNTHETIC_START ?? '2024-01-01T00:00:00Z',
  }
}
