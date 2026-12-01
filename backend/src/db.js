import pg from 'pg'
import dotenv from 'dotenv'
dotenv.config()
const { Pool } = pg
export const pool = new Pool({ connectionString: process.env.DATABASE_URL })
export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL CHECK (role IN ('patient','doctor','receptionist','admin')),
      specialty VARCHAR(120),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS availability (
      id BIGSERIAL PRIMARY KEY,
      doctor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      CHECK (ends_at > starts_at),
      UNIQUE (doctor_id, starts_at, ends_at)
    );
    CREATE INDEX IF NOT EXISTS availability_start_idx ON availability(starts_at);
    CREATE TABLE IF NOT EXISTS appointments (
      id BIGSERIAL PRIMARY KEY,
      patient_id BIGINT NOT NULL REFERENCES users(id),
      doctor_id BIGINT NOT NULL REFERENCES users(id),
      availability_id BIGINT NOT NULL REFERENCES availability(id),
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (availability_id)
    );
    CREATE INDEX IF NOT EXISTS appointments_patient_idx ON appointments(patient_id, starts_at);
    CREATE INDEX IF NOT EXISTS appointments_doctor_idx ON appointments(doctor_id, starts_at);
    CREATE TABLE IF NOT EXISTS visit_notes (
      id BIGSERIAL PRIMARY KEY,
      appointment_id BIGINT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      author_id BIGINT NOT NULL REFERENCES users(id),
      note TEXT NOT NULL CHECK (length(note) <= 10000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS prescriptions (
      id BIGSERIAL PRIMARY KEY,
      appointment_id BIGINT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      doctor_id BIGINT NOT NULL REFERENCES users(id),
      medication VARCHAR(200) NOT NULL,
      instructions TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `)
}
