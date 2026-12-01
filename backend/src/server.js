import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { pool, initializeDatabase } from './db.js'

const app = express()
const PORT = Number(process.env.PORT || 8000)
const secret = process.env.SECRET_KEY
if (!secret || secret.length < 24) throw new Error('SECRET_KEY must be configured with at least 24 characters')
app.use(helmet())
app.use(cors({ origin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map(s => s.trim()) }))
app.use(express.json({ limit: '32kb' }))

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
const roles = (...allowed) => (req, res, next) => {
  if (!req.user || !allowed.includes(req.user.role)) return res.status(403).json({ detail: 'Insufficient permissions' })
  next()
}
const auth = asyncRoute(async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  if (!token) return res.status(401).json({ detail: 'Authentication required' })
  try {
    const claims = jwt.verify(token, secret, { algorithms: ['HS256'] })
    const { rows } = await pool.query('SELECT id,name,email,role,specialty FROM users WHERE id=$1', [claims.sub])
    if (!rows[0]) return res.status(401).json({ detail: 'Invalid credentials' })
    req.user = rows[0]; next()
  } catch { return res.status(401).json({ detail: 'Invalid or expired credentials' }) }
})
const parse = (schema, input) => schema.parse(input)
const emailSchema = z.string().email().max(255)
const passwordSchema = z.string().min(12).max(128)
const userView = 'id,name,email,role,specialty'

app.get('/health', asyncRoute(async (_req, res) => { await pool.query('SELECT 1'); res.json({ status: 'ok' }) }))
app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(2).max(120), email: emailSchema, password: passwordSchema }), req.body)
  const hash = await bcrypt.hash(body.password, 12)
  try {
    const { rows } = await pool.query(`INSERT INTO users(name,email,password_hash,role) VALUES($1,lower($2),$3,'patient') RETURNING ${userView}`, [body.name, body.email, hash])
    res.status(201).json(rows[0])
  } catch (e) { if (e.code === '23505') return res.status(409).json({ detail: 'An account with this email already exists' }); throw e }
}))
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const body = parse(z.object({ email: emailSchema, password: z.string().min(1).max(128) }), req.body)
  const { rows } = await pool.query('SELECT * FROM users WHERE email=lower($1)', [body.email])
  if (!rows[0] || !(await bcrypt.compare(body.password, rows[0].password_hash))) return res.status(401).json({ detail: 'Incorrect email or password' })
  const user = rows[0]
  res.json({ access_token: jwt.sign({ sub: String(user.id) }, secret, { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '30m' }), token_type: 'bearer', user: { id: user.id, name: user.name, email: user.email, role: user.role, specialty: user.specialty } })
}))
app.get('/api/me', auth, (req, res) => res.json(req.user))
app.post('/api/users', auth, roles('admin'), asyncRoute(async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(2).max(120), email: emailSchema, password: passwordSchema, role: z.enum(['doctor','receptionist','admin']), specialty: z.string().max(120).optional() }), req.body)
  const hash = await bcrypt.hash(body.password, 12)
  try { const { rows } = await pool.query(`INSERT INTO users(name,email,password_hash,role,specialty) VALUES($1,lower($2),$3,$4,$5) RETURNING ${userView}`, [body.name, body.email, hash, body.role, body.specialty || null]); res.status(201).json(rows[0]) }
  catch (e) { if (e.code === '23505') return res.status(409).json({ detail: 'An account with this email already exists' }); throw e }
}))
app.get('/api/doctors', asyncRoute(async (_req, res) => { const { rows } = await pool.query(`SELECT ${userView} FROM users WHERE role='doctor' ORDER BY name`); res.json(rows) }))
app.get('/api/availability', asyncRoute(async (req, res) => {
  const values = []; let where = `WHERE u.role='doctor' AND a.starts_at > now() AND NOT EXISTS (SELECT 1 FROM appointments ap WHERE ap.availability_id=a.id AND ap.status='booked')`
  if (req.query.doctor_id) { values.push(Number(req.query.doctor_id)); where += ` AND a.doctor_id=$${values.length}` }
  const { rows } = await pool.query(`SELECT a.id,a.doctor_id,a.starts_at,a.ends_at FROM availability a JOIN users u ON u.id=a.doctor_id ${where} ORDER BY a.starts_at LIMIT 200`, values); res.json(rows)
}))
app.post('/api/availability', auth, roles('doctor'), asyncRoute(async (req, res) => {
  const body = parse(z.object({ starts_at: z.string().datetime({ offset: true }), ends_at: z.string().datetime({ offset: true }) }), req.body)
  if (new Date(body.ends_at) <= new Date(body.starts_at) || new Date(body.starts_at) <= new Date()) return res.status(422).json({ detail: 'Availability must be in the future and end after it starts' })
  const conflict = await pool.query('SELECT 1 FROM availability WHERE doctor_id=$1 AND starts_at < $3 AND ends_at > $2', [req.user.id, body.starts_at, body.ends_at])
  if (conflict.rowCount) return res.status(409).json({ detail: 'Availability overlaps an existing slot' })
  const { rows } = await pool.query('INSERT INTO availability(doctor_id,starts_at,ends_at) VALUES($1,$2,$3) RETURNING id,doctor_id,starts_at,ends_at', [req.user.id, body.starts_at, body.ends_at]); res.status(201).json(rows[0])
}))
app.post('/api/appointments', auth, roles('patient'), asyncRoute(async (req, res) => {
  const body = parse(z.object({ doctor_id: z.coerce.number().int().positive(), availability_id: z.coerce.number().int().positive() }), req.body)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const slot = await client.query("SELECT * FROM availability WHERE id=$1 AND doctor_id=$2 AND starts_at>now() FOR UPDATE", [body.availability_id, body.doctor_id])
    if (!slot.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ detail: 'Available slot not found' }) }
    const { starts_at, ends_at } = slot.rows[0]
    const booked = await client.query("SELECT 1 FROM appointments WHERE availability_id=$1 AND status='booked'", [body.availability_id])
    if (booked.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ detail: 'This time has already been booked' }) }
    const result = await client.query("INSERT INTO appointments(patient_id,doctor_id,availability_id,starts_at,ends_at) VALUES($1,$2,$3,$4,$5) RETURNING *", [req.user.id, body.doctor_id, body.availability_id, starts_at, ends_at])
    await client.query('COMMIT'); res.status(201).json(result.rows[0])
  } catch (e) { await client.query('ROLLBACK'); throw e } finally { client.release() }
}))
app.get('/api/appointments', auth, asyncRoute(async (req, res) => {
  const values = []; let where = ''
  if (req.user.role === 'patient') { values.push(req.user.id); where = 'WHERE a.patient_id=$1' }
  if (req.user.role === 'doctor') { values.push(req.user.id); where = 'WHERE a.doctor_id=$1' }
  const { rows } = await pool.query(`SELECT a.*,p.name AS patient_name,d.name AS doctor_name FROM appointments a JOIN users p ON p.id=a.patient_id JOIN users d ON d.id=a.doctor_id ${where} ORDER BY a.starts_at DESC LIMIT 200`, values); res.json(rows)
}))
app.patch('/api/appointments/:id/cancel', auth, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM appointments WHERE id=$1', [req.params.id]); const a = rows[0]
  if (!a) return res.status(404).json({ detail: 'Appointment not found' })
  if (!['admin','receptionist'].includes(req.user.role) && ![String(a.patient_id),String(a.doctor_id)].includes(String(req.user.id))) return res.status(403).json({ detail: 'You cannot cancel this appointment' })
  if (a.status === 'cancelled') return res.status(409).json({ detail: 'Appointment is already cancelled' })
  const result = await pool.query("UPDATE appointments SET status='cancelled' WHERE id=$1 RETURNING *", [a.id]); res.json(result.rows[0])
}))
async function appointmentAccess(id, user, write = false) {
  const { rows } = await pool.query('SELECT * FROM appointments WHERE id=$1', [id]); const a = rows[0]
  if (!a) return { error: 404 }
  if (user.role === 'patient' && String(a.patient_id) !== String(user.id)) return { error: 403 }
  if (user.role === 'doctor' && String(a.doctor_id) !== String(user.id)) return { error: 403 }
  if (write && !['doctor','receptionist','admin'].includes(user.role)) return { error: 403 }
  if (write && user.role === 'doctor' && String(a.doctor_id) !== String(user.id)) return { error: 403 }
  return { appointment: a }
}
app.get('/api/appointments/:id/notes', auth, asyncRoute(async (req, res) => {
  const access = await appointmentAccess(req.params.id, req.user); if (access.error) return res.status(access.error).json({ detail: 'Not authorized or appointment not found' })
  const { rows } = await pool.query('SELECT n.id,n.appointment_id,n.author_id,n.note,n.created_at,u.name AS author_name FROM visit_notes n JOIN users u ON u.id=n.author_id WHERE appointment_id=$1 ORDER BY n.created_at', [req.params.id]); res.json(rows)
}))
app.post('/api/appointments/:id/notes', auth, asyncRoute(async (req, res) => {
  const access = await appointmentAccess(req.params.id, req.user, true); if (access.error) return res.status(access.error).json({ detail: 'Not authorized or appointment not found' })
  const body = parse(z.object({ note: z.string().trim().min(1).max(10000) }), req.body)
  const { rows } = await pool.query('INSERT INTO visit_notes(appointment_id,author_id,note) VALUES($1,$2,$3) RETURNING id,appointment_id,author_id,note,created_at', [req.params.id, req.user.id, body.note]); res.status(201).json(rows[0])
}))
app.get('/api/appointments/:id/prescriptions', auth, asyncRoute(async (req, res) => {
  const access = await appointmentAccess(req.params.id, req.user); if (access.error) return res.status(access.error).json({ detail: 'Not authorized or appointment not found' })
  const { rows } = await pool.query('SELECT id,appointment_id,doctor_id,medication,instructions,created_at FROM prescriptions WHERE appointment_id=$1 ORDER BY created_at DESC', [req.params.id]); res.json(rows)
}))
app.post('/api/appointments/:id/prescriptions', auth, roles('doctor'), asyncRoute(async (req, res) => {
  const access = await appointmentAccess(req.params.id, req.user, true); if (access.error) return res.status(access.error).json({ detail: 'Not authorized or appointment not found' })
  const body = parse(z.object({ medication: z.string().trim().min(1).max(200), instructions: z.string().trim().min(1).max(4000) }), req.body)
  const { rows } = await pool.query('INSERT INTO prescriptions(appointment_id,doctor_id,medication,instructions) VALUES($1,$2,$3,$4) RETURNING id,appointment_id,doctor_id,medication,instructions,created_at', [req.params.id, req.user.id, body.medication, body.instructions]); res.status(201).json(rows[0])
}))
app.use((err, _req, res, _next) => {
  if (err instanceof z.ZodError) return res.status(422).json({ detail: err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ') })
  console.error(err)
  res.status(500).json({ detail: 'Internal server error' })
})
await initializeDatabase()
app.listen(PORT, '0.0.0.0', () => console.log(`Clinic API listening on ${PORT}`))
