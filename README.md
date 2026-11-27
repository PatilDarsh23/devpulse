# DevPulse

DevPulse is a cloud-service cost and API telemetry dashboard built with Node.js, Express, MySQL, and vanilla JavaScript. It supports account registration, per-user service tracking, budget alerts, health-log history, and live HTTP probes.

## Features

- Password hashing with `bcryptjs` and JWT bearer authentication.
- Service CRUD, dashboard KPIs, health-log history, and alert resolution.
- Budget alerts when spend crosses 85% or 100% of a service's monthly budget.
- Live HTTP GET probes with an 8-second timeout and recorded status/latency.
- Public-address-only probes; private, loopback, and link-local destinations are blocked, and redirects are not followed.
- Responsive dark dashboard with service filters, simulated pings, and probe history.

Live probes are restricted to HTTP(S) endpoints that resolve only to public IP addresses. Redirects are not followed. Probe only services you own or are authorized to monitor.

## Requirements

- Node.js 18 or newer
- MySQL with the DevPulse tables: `users`, `cloud_services`, `health_logs`, and `budget_alerts`

## Setup

1. Install dependencies:

   ```sh
   npm install
   ```

2. Create the database in MySQL, then import [`schema.sql`](./schema.sql) into it. The script creates the four tables but does not create or select a database.

3. Create a `.env` file in the project root:

   ```dotenv
   PORT=3000
   DB_HOST=localhost
   DB_USER=root
   DB_PASSWORD=your_mysql_password
   DB_NAME=devpulse_db
   DB_PORT=3306
   JWT_SECRET=replace_with_a_long_random_secret
   ```

   Generate a local JWT secret with:

   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Never commit `.env`; it is excluded by `.gitignore`.

4. Start the development server:

   ```sh
   npm run dev
   ```

5. Open [http://localhost:3000](http://localhost:3000).

## Railway configuration

The server listens on Railway's injected `PORT` and binds to `0.0.0.0`. Configure `MYSQLHOST`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE`, and `MYSQLPORT` from the Railway MySQL service, plus a strong `JWT_SECRET`. The database pool falls back to the corresponding `DB_*` variables for local development. Keep `.env` local and do not upload it.

## API overview

- `POST /api/auth/register` and `POST /api/auth/login`
- `GET /api/health`
- `GET /api/services/dashboard/summary`
- `GET`, `POST`, `PUT`, and `DELETE /api/services`
- `POST /api/services/:id/probe` for a live probe
- `GET /api/services/:id/logs` for the latest telemetry history
- `POST /api/services/:id/logs` to record a simulated ping
- `PATCH /api/services/alerts/:alertId/resolve`

Service endpoints, logs, and alerts are scoped to the authenticated user. Public registration creates developer accounts; it does not grant admin access.
