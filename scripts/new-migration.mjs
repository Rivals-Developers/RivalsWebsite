#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function utcTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds())
  )
}

const rawName = process.argv.slice(2).join('_').trim()
if (!rawName) {
  console.error('Usage: npm run db:new <migration_name>')
  process.exit(1)
}

const slug = rawName
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '_')
  .replace(/^_+|_+$/g, '')

if (!slug) {
  console.error(`Could not derive a valid snake_case slug from "${rawName}".`)
  process.exit(1)
}

const dir = join(process.cwd(), 'supabase', 'migrations')
mkdirSync(dir, { recursive: true })

const filename = `${utcTimestamp()}_${slug}.sql`
const target = join(dir, filename)

if (existsSync(target)) {
  console.error(`Migration already exists: ${target}`)
  process.exit(1)
}

writeFileSync(target, `-- ${slug.replaceAll('_', ' ')}\n\n`)
console.log(`Created supabase/migrations/${filename}`)
