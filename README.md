# Clinic Management System

A clinic-management starter built with **React, Node.js/Express, and PostgreSQL**. Includes role-aware accounts, clinician availability, appointment booking/cancellation, visit notes, and prescriptions. Use synthetic data only—this is not a production-ready medical records system.

## Run with Docker

Requirements: Docker Compose.

```sh
cp .env.example .env
# Change JWT_SECRET before any non-local use.
docker compose up --build
```

- Web: http://localhost:5173
- API: http://localhost:8000
- Health check: http://localhost:8000/health

Register the first patient through the UI. Create the first administrator with `docker compose exec api npm run create-admin -- --email admin@example.test --password 'Use-A-Long-Unique-Password!'`. Administrators can create clinician and receptionist accounts using `POST /api/users`.

## API

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/me`
- `GET /api/doctors`
- `GET/POST /api/availability` (doctor creates slots)
- `GET/POST /api/appointments`, `PATCH /api/appointments/:id/cancel`
- `GET/POST /api/appointments/:id/notes` (doctor/receptionist/admin; scoped to appointment)
- `GET/POST /api/appointments/:id/prescriptions` (doctor; scoped to appointment)
- `POST /api/users` (admin provisions staff)

## Local development

Start PostgreSQL (`docker compose up db -d`), then in `backend/`: `npm install && npm run dev`. In `frontend/`: `npm install && npm run dev`. Copy `.env.example` to `.env`; local API expects PostgreSQL at `localhost:5432`.

The API initializes its schema at startup for a simple local setup. Add reviewed migrations, tested authorization, backups, monitoring, rate limits, secure session management, email verification/recovery, audit logging, secret management, and TLS before deployment. This demo stores its bearer token in browser local storage. Do not enter real patient information or deploy for clinical use without a formal security, privacy, and compliance review.
