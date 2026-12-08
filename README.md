# Bingo Platform Backend

Modular monolith backend foundation for the Bingo Platform, built with Node.js, JavaScript (ES modules), Express.js, and PostgreSQL (`pg`).

## Architecture Overview

The backend follows a modular monolith structure designed for local-first development and clear separation of responsibilities:

- `src/config/env.js` — Explicit `APP_ENV` environment loading via `dotenv` (without overriding existing process variables) and startup validation for `APP_ENV`, `NODE_ENV`, `PORT`, `DATABASE_URL`, `DB_POOL_MAX`, and `DB_CONNECTION_TIMEOUT_MS`.
- `scripts/with-env.js` — Cross-platform launcher that passes an explicit `APP_ENV` without overriding an already-defined conflicting `APP_ENV`.
- `src/db/pool.js` — Centralized singleton PostgreSQL connection pool (`pg`), Neon-safe SSL configuration (with certificate verification enabled), idle error handling, health check helper, and graceful pool shutdown.
- `src/db/migrate.js` — Transactional migration runner supporting `.sql` and `.js` migrations in predictable order with `schema_migrations` tracking.
- `src/db/migrations/` — Ordered database migrations (`001_create_schema_migrations.sql`).
- `src/app.js` — Express application factory with Helmet security headers, bounded JSON body parsing (`16kb`), `/api/v1` API route mounting, centralized 404 handling, and centralized error handling.
- `src/routes/health.routes.js` — Versioned health check routes (`GET /api/v1/health` and `GET /api/v1/health/database`).
- `src/middleware/not-found.js` — Centralized 404 JSON response handler.
- `src/middleware/error-handler.js` — Centralized error handler that prevents leaking stack traces, internal file paths, or secrets.
- `src/server.js` — HTTP server entry point with graceful HTTP and PostgreSQL pool shutdown on `SIGINT` and `SIGTERM`.
- `tests/` — Automated integration and validation tests using Node.js's built-in `node:test` runner.

## Requirements

- Node.js `v24.x` (tested with `v24.19.0`)
- npm `12.x` (tested with `12.2.0`)
- PostgreSQL (optional for starting the API; required for `/api/v1/health/database` to report reachable and for running migrations)

## Installation

Install the backend dependencies:

```powershell
npm install
```

## Environment Setup

The platform supports four isolated database environments selected explicitly via `APP_ENV`:

| `APP_ENV`    | File              | Purpose                        | Database Target        | Destructive Tests Allowed |
| ------------ | ----------------- | ------------------------------ | ---------------------- | ------------------------- |
| `local`      | `.env.local`      | Local PostgreSQL development   | `bingo_platform_dev`   | No                        |
| `test.local` | `.env.test.local` | Local PostgreSQL testing       | `bingo_platform_test`  | Yes                       |
| `neon`       | `.env.neon`       | Neon cloud development         | `production` branch    | No                        |
| `test.neon`  | `.env.test.neon`  | Neon cloud integration testing | `test` branch          | Yes                       |

### Selecting `APP_ENV`

- Setting `APP_ENV` loads **only** its mapped `.env.*` file using `dotenv` with `override: false` (already-defined process environment variables are never overwritten).
- Unknown `APP_ENV` values or missing mapped files fail immediately — the loader never silently falls back to `.env` or another database.
- When `APP_ENV` is omitted (for example during unit tests), no `.env.*` file is loaded automatically and `DATABASE_URL` remains optional.

Cross-platform npm scripts set `APP_ENV` explicitly:

```powershell
# Local development
npm run dev:local

# Neon cloud development
npm run dev:neon
```

Or set `APP_ENV` directly in PowerShell:

```powershell
$env:APP_ENV = "local"
npm start
```

### Secret Protection

- `.gitignore` excludes `.env` and all `.env.*` files (`.env.local`, `.env.test.local`, `.env.neon`, `.env.test.neon`), while allowing `.env.example`.
- Never place real passwords, tokens, or connection strings in source code, `.env.example`, logs, or Git.
- Validation error messages and safe environment summaries never print `DATABASE_URL` or credentials.

Available variables:

| Variable                   | Allowed Values                      | Default       | Description                                      |
| -------------------------- | ----------------------------------- | ------------- | ------------------------------------------------ |
| `APP_ENV`                  | `local`, `test.local`, `neon`, `test.neon` | *(unset)* | Explicit environment file selector               |
| `NODE_ENV`                 | `development`, `test`, `production` | `development` (`test` for `test.*`) | Application runtime mode |
| `PORT`                     | `1`–`65535`                         | `3000`        | HTTP server listening port                       |
| `DATABASE_URL`             | `postgresql://...` or `postgres://` | *(unset; required when `APP_ENV` is set)* | PostgreSQL connection string |
| `DB_POOL_MAX`              | `1`–`100`                           | `10`          | Maximum PostgreSQL pool client count             |
| `DB_CONNECTION_TIMEOUT_MS` | `100`–`60000`                       | `5000`        | PostgreSQL connection timeout in milliseconds    |

### Local vs. Neon Usage

- **Local PostgreSQL (`.env.local`, `.env.test.local`):** Connect to local PostgreSQL (`bingo_platform_dev` for development, `bingo_platform_test` for testing) using standard `postgresql://` URLs:

```dotenv
DATABASE_URL=postgresql://bingo_app:YOUR_PASSWORD@localhost:5432/bingo_platform_dev
```

- **Neon Cloud PostgreSQL (`.env.neon`, `.env.test.neon`):** Use Neon pooled connection endpoints with TLS and channel binding (`?sslmode=require&channel_binding=require`). The Neon `production` branch is used strictly as the cloud development database (`APP_ENV=neon`), while the `test` branch (`APP_ENV=test.neon`) is isolated for cloud integration testing:

```dotenv
DATABASE_URL=postgresql://USER:YOUR_PASSWORD@ep-example-pooler.region.aws.neon.tech/bingo_platform?sslmode=require&channel_binding=require
```

### Why Destructive Tests Must Only Use Test Environments

Destructive test operations (creating/dropping temporary test tables, inserting/deleting test rows, or testing migration failure rollbacks) must **only** run against `APP_ENV=test.local` or `APP_ENV=test.neon`. Running destructive tests against `APP_ENV=local` or `APP_ENV=neon` (cloud development) is explicitly rejected by `assertSafeForDestructiveTests()` to prevent corrupting shared development state or schemas.

## Running the Server

Start the development server using Node's built-in watch mode for a specific environment:

```powershell
npm run dev:local
npm run dev:neon
```

Start the server without watch mode:

```powershell
npm run start:local
npm run start:neon
```

## Running Migrations

Apply pending database migrations for an explicit environment:

```powershell
npm run migrate:local
npm run migrate:test:local
npm run migrate:neon
npm run migrate:test:neon
```

## Running Tests

Run the automated unit test suite (no database connection required):

```powershell
npm test
npm run test:env
```

## Health Endpoints

- **Application Health:** `GET /api/v1/health`
  - **Success (`200 OK`):**
    ```json
    {
      "status": "ok",
      "service": "bingo-platform-api"
    }
    ```
- **Database Health:** `GET /api/v1/health/database`
  - **Reachable (`200 OK`):**
    ```json
    {
      "status": "ok",
      "service": "bingo-platform-api",
      "database": {
        "configured": true,
        "reachable": true
      }
    }
    ```
  - **Not Configured or Unavailable (`503 Service Unavailable`):**
    ```json
    {
      "status": "error",
      "service": "bingo-platform-api",
      "database": {
        "configured": false,
        "reachable": false
      },
      "error": {
        "code": "DATABASE_NOT_CONFIGURED",
        "message": "Database is not configured"
      }
    }
    ```

## Current Implementation Status

Implemented (Tasks 2 & 3 — Backend & PostgreSQL Database Foundation):

- Express.js application setup using ES modules
- Environment loading and validation (`NODE_ENV`, `PORT`, `DATABASE_URL`, `DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS`)
- Security baseline (Helmet headers, `x-powered-by` disabled, `16kb` JSON body limit, no unrestricted CORS)
- Centralized PostgreSQL singleton pool (`pg`) with Neon-safe SSL verification and idle error handling
- Versioned `/api/v1/health` and `/api/v1/health/database` endpoints
- Transactional migration runner and `schema_migrations` tracking foundation
- Centralized 404 and safe error handling
- Graceful HTTP and database pool shutdown on `SIGINT` and `SIGTERM`
- Automated tests with `node:test`

Not yet implemented (planned for later tasks):

- Authentication and user accounts
- Telegram bot integration
- Wallets, deposits, withdrawals, Bingo cards, games, prize distribution, and audit records
