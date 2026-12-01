import bcrypt from 'bcryptjs'
import { pool, initializeDatabase } from './db.js'
const args = process.argv.slice(2)
const value = key => args[args.indexOf(key) + 1]
const email = value('--email')
const password = value('--password')
if (!email || !password || password.length < 12) {
  console.error("Usage: npm run create-admin -- --email admin@example.test --password 'at-least-12-characters'")
  process.exit(1)
}
await initializeDatabase()
const hash = await bcrypt.hash(password, 12)
try {
  const { rows } = await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,lower($2),$3,'admin') RETURNING id,name,email,role", ['Clinic Administrator', email, hash])
  console.log('Created administrator:', rows[0])
} catch (error) {
  if (error.code === '23505') console.error('An account with that email already exists')
  else throw error
  process.exitCode = 1
} finally { await pool.end() }
