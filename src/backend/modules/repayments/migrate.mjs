const { runMigrations } = await import(
  new URL('../../../../migrations/migrate.mjs', import.meta.url).href
)

await runMigrations()
