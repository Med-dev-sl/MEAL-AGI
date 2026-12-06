# Meal AGI

## Local development

Requirements: Node.js and Docker with the Compose plugin.

1. Copy `.env.example` to `.env`.
2. Start the local PostgreSQL database:

   ```sh
   npm run db:up
   ```

3. In one terminal, start the API:

   ```sh
   npm run server:dev
   ```

4. In another terminal, start the frontend:

   ```sh
   npm run dev
   ```

The Express API listens on `http://localhost:3001`. The Vite dev server proxies
`/api` requests to it. `GET /api/health` checks the database connection.

Stop PostgreSQL with `npm run db:down`. The database data is stored in the
`postgres_data` Docker volume and is preserved when the container is stopped.
