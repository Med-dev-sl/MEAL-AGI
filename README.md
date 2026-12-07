# Meal AGI

## Local development

Requirements: Node.js and Docker with the Compose plugin.

1. Copy `.env.example` to `.env`.
2. Set `SESSION_SECRET` in `.env` to a random value of at least 32 bytes (for
   example, generate one with `openssl rand -hex 32`).
3. Start the local PostgreSQL database:

   ```sh
   npm run db:up
   ```

4. Create the initial superadmin account:

   ```sh
   npm run admin:create-superadmin
   ```

   Enter the account email and a password of at least 12 characters when
   prompted. Password input is masked; only a bcrypt hash is stored. The
   bootstrap command will not overwrite an existing account.

5. In one terminal, start the API:

   ```sh
   npm run server:dev
   ```

6. In another terminal, start the frontend:

   ```sh
   npm run dev
   ```

The Express API listens on the port configured by `PORT` (default `3001`).
The Vite dev server proxies `/api` requests to that port. Visit `/login` to
sign in and `/dashboard` for the superadmin console. `GET /api/health` checks
the database connection.

Authentication uses PostgreSQL-backed sessions, HTTP-only `SameSite=Strict`
cookies, CSRF tokens, login rate limiting, Helmet security headers, and
parameterized database queries. Cookies are marked `Secure` when
`NODE_ENV=production`. Public account creation is disabled; provision accounts
through a trusted administrative process.

Stop PostgreSQL with `npm run db:down`. The database data is stored in the
`postgres_data` Docker volume and is preserved when the container is stopped.
