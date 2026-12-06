import 'dotenv/config'

export const port = Number(process.env.PORT ?? 3001)
export const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required. Copy .env.example to .env.')
}
