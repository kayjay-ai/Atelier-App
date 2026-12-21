import fs from 'node:fs'
import pg from 'pg'

// =============================================================================
// The API's Postgres connection (AWS RDS), behind the same query calls the
// code already uses (the subset of supabase-js it relies on):
//
//   db.from('t').select('a, b, rel(c)').eq('x', 1).order('a').limit(5).maybeSingle()
//   db.from('t').insert(row).select('id').single()
//   db.from('t').update(patch).eq('id', id).select('id')
//   db.from('t').upsert(rows, { onConflict: 'a,b', ignoreDuplicates })
//   db.from('t').delete({ count: 'exact' }).lt('expires_at', now)
//   db.from('t').select('id', { count: 'exact', head: true })
//   db.rpc('fn', { p_a: 1 })
//
// Every call resolves to { data, error, count } and never throws, as before.
// Answers keep PostgREST's shapes: timestamps as ISO strings, bigint and
// numeric as numbers, a function's scalar / row / set as PostgREST returns it,
// error codes from Postgres (42703, 42P01, 42883, 23505…) or PGRST116 / PGRST202.
//
// Env: DATABASE_URL (postgres://user:pass@host:5432/db), DATABASE_CA_FILE (the
// RDS certificate bundle; required for a remote host: connections are TLS with
// the server's certificate checked), DATABASE_SSL=off only for a local database.
// =============================================================================

const TYPE = pg.types
TYPE.setTypeParser(20, (v) => Number(v)) // int8: PostgREST answers a number
TYPE.setTypeParser(1700, (v) => Number(v)) // numeric
TYPE.setTypeParser(1184, (v) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')) // timestamptz → ISO
TYPE.setTypeParser(1114, (v) => v.replace(' ', 'T')) // timestamp
TYPE.setTypeParser(1082, (v) => v) // date stays YYYY-MM-DD

let pool = null
let poolFor = ''

function connectionConfig(raw) {
  const url = new URL(raw)
  const sslmode = url.searchParams.get('sslmode')
  url.searchParams.delete('sslmode')
  url.searchParams.delete('sslrootcert')
  const local = /^(localhost|127\.0\.0\.1|::1)$/.test(url.hostname)
  const off = sslmode === 'disable' || /^(off|false|0)$/i.test(process.env.DATABASE_SSL ?? '')
  let ssl = false
  if (!off) {
    const caFile = (process.env.DATABASE_CA_FILE || '').trim()
    if (caFile) ssl = { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true }
    else if (!local) ssl = { rejectUnauthorized: true }
  }
  return { connectionString: url.toString(), ssl }
}

/** The shared pool, or null when DATABASE_URL is unset (local dev without a database). */
export function pgPool() {
  const raw = (process.env.DATABASE_URL || '').trim()
  if (!raw) return null
  if (!pool || poolFor !== raw) {
    pool?.end().catch(() => {})
    pool = new pg.Pool({
      ...connectionConfig(raw),
      max: Number(process.env.DATABASE_POOL_MAX) || 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 20_000,
      application_name: 'atelier-api',
      options: '-c timezone=UTC',
    })
    pool.on('error', (err) => console.error('[Atelier] database pool error:', err?.message))
    // DATABASE_ROLE: the role the login works as (atelier_api on RDS, as the admin API does).
    const role = (process.env.DATABASE_ROLE || '').trim()
    if (role) {
      if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('DATABASE_ROLE is not a valid role name')
      pool.on('connect', (client) => { client.query(`set role ${role}`).catch((err) => console.error('[Atelier] set role failed:', err?.message)) })
    }
    poolFor = raw
    meta.clear()
  }
  return pool
}

// ── identifiers ──────────────────────────────────────────────────────────────

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
function qi(name) {
  if (!IDENT.test(name)) throw dbError('PGRST100', `Invalid name: ${name}`)
  return `"${name}"`
}

function dbError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, details: null, hint: null, ...extra })
}

/** A Postgres error as supabase-js reported it: { code, message, details, hint }. */
function asError(err) {
  if (!err) return null
  // A missing table, column or function may be added by a migration later: look again next time.
  if (/^(42703|42P01|42883|PGRST202)$/.test(String(err.code ?? ''))) meta.clear()
  return { code: err.code ?? null, message: err.message ?? String(err), details: err.detail ?? err.details ?? null, hint: err.hint ?? null }
}

// ── catalog (cached per pool) ────────────────────────────────────────────────

const meta = new Map()
async function cached(key, load) {
  if (!meta.has(key)) meta.set(key, load().catch((e) => { meta.delete(key); throw e }))
  const value = await meta.get(key)
  // Nothing found (a table or function not created yet) is not remembered.
  if ((value?.size ?? value?.length) === 0) meta.delete(key)
  return value
}

/** column → { type (format_type), json, array } for a table or view in public. */
function columnsOf(run, table) {
  return cached(`cols:${table}`, async () => {
    const { rows } = await run(
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, t.typname, t.typcategory
         from pg_attribute a
         join pg_class c on c.oid = a.attrelid
         join pg_namespace n on n.oid = c.relnamespace
         join pg_type t on t.oid = a.atttypid
        where n.nspname = 'public' and c.relname = $1 and a.attnum > 0 and not a.attisdropped`, [table])
    const out = new Map()
    for (const r of rows) out.set(r.name, { type: r.type, json: r.typname === 'json' || r.typname === 'jsonb', array: r.typcategory === 'A' })
    return out
  })
}

function primaryKeyOf(run, table) {
  return cached(`pk:${table}`, async () => {
    const { rows } = await run(
      `select a.attname as name
         from pg_index i
         join pg_class c on c.oid = i.indrelid
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where n.nspname = 'public' and c.relname = $1 and i.indisprimary`, [table])
    return rows.map((r) => r.name)
  })
}

/** Foreign keys between two public tables, either way round. */
function foreignKeys(run, a, b) {
  const key = [a, b].sort().join('|')
  return cached(`fk:${key}`, async () => {
    const { rows } = await run(
      `select src.relname as src, tgt.relname as tgt,
              array(select att.attname::text from unnest(con.conkey) with ordinality k(num, i)
                     join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.num order by k.i) as src_cols,
              array(select att.attname::text from unnest(con.confkey) with ordinality k(num, i)
                     join pg_attribute att on att.attrelid = con.confrelid and att.attnum = k.num order by k.i) as tgt_cols
         from pg_constraint con
         join pg_class src on src.oid = con.conrelid
         join pg_class tgt on tgt.oid = con.confrelid
         join pg_namespace n on n.oid = src.relnamespace
        where con.contype = 'f' and n.nspname = 'public'
          and ((src.relname = $1 and tgt.relname = $2) or (src.relname = $2 and tgt.relname = $1))`, [a, b])
    return rows
  })
}

function functionsNamed(run, name) {
  return cached(`fn:${name}`, async () => {
    const { rows } = await run(
      `select p.proargnames as names, p.proargmodes::text[] as modes, p.pronargs as nargs, p.pronargdefaults as ndefaults,
              array(select format_type(t, null) from unnest(p.proargtypes) t) as argtypes,
              p.proretset as retset, rt.typtype as rettyptype, rt.typname as rettypname
         from pg_proc p
         join pg_type rt on rt.oid = p.prorettype
        where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [name])
    return rows.map((r) => {
      const modes = r.modes ?? null
      const names = r.names ?? []
      const inputs = modes ? names.filter((_, i) => modes[i] === 'i' || modes[i] === 'b' || modes[i] === 'v') : names.slice(0, r.nargs)
      return { ...r, inputs }
    })
  })
}

// ── select strings: 'a, b:c, rel(x, other(y)), kids(count)' ─────────────────

function splitTop(s) {
  const out = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

export function parseSelect(s) {
  return splitTop(String(s ?? '*').replace(/\s+/g, ' ')).map((item) => {
    const m = /^(?:([A-Za-z_][A-Za-z0-9_]*):)?\s*([A-Za-z_][A-Za-z0-9_]*|\*)(?:!([A-Za-z_][A-Za-z0-9_]*))?\s*(?:\((.*)\))?$/.exec(item)
    if (!m) throw dbError('PGRST100', `Unsupported select item: ${item}`)
    const [, alias, name, hint, inner] = m
    if (inner !== undefined) return { kind: 'embed', alias: alias || name, table: name, hint: hint || null, select: inner.trim() || '*' }
    return { kind: 'col', alias: alias || null, name }
  })
}

let aliasSeq = 0
async function compileSelect(run, table, alias, select) {
  const parts = []
  for (const item of parseSelect(select)) {
    if (item.kind === 'col') {
      parts.push(item.name === '*' ? `${alias}.*` : `${alias}.${qi(item.name)}${item.alias ? ` as ${qi(item.alias)}` : ''}`)
      continue
    }
    const rel = await relationship(run, table, item.table, item.hint)
    const a2 = `_t${++aliasSeq}`
    const on = rel.local.map((col, i) => `${a2}.${qi(rel.remote[i])} = ${alias}.${qi(col)}`).join(' and ')
    if (/^count$/i.test(item.select)) {
      parts.push(`jsonb_build_array(jsonb_build_object('count', (select count(*) from public.${qi(item.table)} ${a2} where ${on}))) as ${qi(item.alias)}`)
      continue
    }
    const inner = await compileSelect(run, item.table, a2, item.select)
    parts.push(rel.toOne
      ? `(select to_jsonb(_x) from (select ${inner} from public.${qi(item.table)} ${a2} where ${on} limit 1) _x) as ${qi(item.alias)}`
      : `coalesce((select jsonb_agg(to_jsonb(_x)) from (select ${inner} from public.${qi(item.table)} ${a2} where ${on}) _x), '[]'::jsonb) as ${qi(item.alias)}`)
  }
  return parts.join(', ')
}

/** How `table` reaches `other`: its own FK (to one) or `other`'s FK back to it (to many). */
async function relationship(run, table, other, hint) {
  const fks = (await foreignKeys(run, table, other)).filter((fk) => !hint || fk.src_cols.includes(hint))
  const out = fks.find((fk) => fk.src === table && fk.tgt === other)
  const back = fks.find((fk) => fk.src === other && fk.tgt === table)
  if (fks.length > 1 && !(out && !back) && !(back && !out)) {
    throw dbError('PGRST201', `More than one relationship between ${table} and ${other}; name the column: ${other}!<column>(...)`)
  }
  if (out) return { toOne: true, local: out.src_cols, remote: out.tgt_cols }
  if (back) return { toOne: false, local: back.tgt_cols, remote: back.src_cols }
  throw dbError('PGRST200', `Could not find a relationship between '${table}' and '${other}' in the schema cache`)
}

// ── filters ──────────────────────────────────────────────────────────────────

const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'like', ilike: 'ilike' }

function literalFromText(op, raw) {
  let v = raw
  if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\"/g, '"')
  if (op === 'is') return v === 'null' ? null : v === 'true' ? true : v === 'false' ? false : v
  if (op === 'in') return splitTop(v.replace(/^\(|\)$/g, '')).map((x) => (/^".*"$/.test(x) ? x.slice(1, -1) : x))
  if (op === 'like' || op === 'ilike') return v.replace(/\*/g, '%')
  return v
}

function condition(col, op, value, params, negate = false, alias = null) {
  const c = alias ? `${alias}.${qi(col)}` : qi(col)
  let sql
  if (op === 'is') {
    const v = value === null ? 'null' : value === true ? 'true' : value === false ? 'false' : null
    if (!v) throw dbError('PGRST100', `is() takes null, true or false (${col})`)
    sql = `${c} is ${v}`
  } else if (op === 'in') {
    params.push(Array.isArray(value) ? value : [value])
    sql = `${c} = any($${params.length})`
  } else if (op === 'eq' && value === null) {
    sql = `${c} is null`
  } else if (OPS[op]) {
    params.push(value)
    sql = `${c} ${OPS[op]} $${params.length}`
  } else {
    throw dbError('PGRST100', `Unsupported filter operator: ${op}`)
  }
  return negate ? `not (${sql})` : sql
}

/** PostgREST's or()/and() text: 'a.eq.1,and(b.lt."x",c.not.is.null)'. */
export function parseLogic(text, params, joiner = 'or', alias = null) {
  const parts = splitTop(text).map((term) => {
    const group = /^(and|or)\((.*)\)$/.exec(term)
    if (group) return `(${parseLogic(group[2], params, group[1], alias)})`
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?([a-z]+)\.(.*)$/.exec(term)
    if (!m) throw dbError('PGRST100', `Unsupported logic term: ${term}`)
    const [, col, not, op, raw] = m
    return condition(col, op, literalFromText(op, raw), params, !!not, alias)
  })
  return parts.join(` ${joiner} `)
}

// ── the builder ──────────────────────────────────────────────────────────────

class Query {
  constructor(db, table) {
    this.db = db
    this.table = table
    this.action = 'select'
    this.columns = '*'
    this.filters = []
    this.orders = []
    this.limitN = null
    this.offsetN = null
    this.singleMode = null // 'one' | 'maybe'
    this.countMode = null
    this.head = false
    this.returning = null
  }

  select(columns = '*', opts = {}) {
    if (this.action === 'select') {
      this.columns = columns
      if (opts.count) this.countMode = opts.count
      if (opts.head) this.head = true
    } else {
      this.returning = columns || '*'
    }
    return this
  }

  insert(values, opts = {}) { this.action = 'insert'; this.values = values; this.opts = opts; return this }
  upsert(values, opts = {}) { this.action = 'upsert'; this.values = values; this.opts = opts; return this }
  update(patch, opts = {}) { this.action = 'update'; this.values = patch; if (opts.count) this.countMode = opts.count; return this }
  delete(opts = {}) { this.action = 'delete'; if (opts.count) this.countMode = opts.count; return this }

  eq(c, v) { this.filters.push([c, 'eq', v]); return this }
  neq(c, v) { this.filters.push([c, 'neq', v]); return this }
  gt(c, v) { this.filters.push([c, 'gt', v]); return this }
  gte(c, v) { this.filters.push([c, 'gte', v]); return this }
  lt(c, v) { this.filters.push([c, 'lt', v]); return this }
  lte(c, v) { this.filters.push([c, 'lte', v]); return this }
  like(c, v) { this.filters.push([c, 'like', v]); return this }
  ilike(c, v) { this.filters.push([c, 'ilike', v]); return this }
  is(c, v) { this.filters.push([c, 'is', v]); return this }
  in(c, v) { this.filters.push([c, 'in', v]); return this }
  not(c, op, v) { this.filters.push([c, op, v, true]); return this }
  or(text) { this.filters.push(['$or', text]); return this }
  match(obj) { for (const [c, v] of Object.entries(obj ?? {})) this.eq(c, v); return this }
  filter(c, op, v) {
    const neg = op.startsWith('not.')
    const bare = neg ? op.slice(4) : op
    this.filters.push([c, bare, typeof v === 'string' ? literalFromText(bare, v) : v, neg])
    return this
  }

  order(col, { ascending = true, nullsFirst } = {}) {
    this.orders.push(`${qi(col)} ${ascending ? 'asc' : 'desc'}${nullsFirst === undefined ? '' : nullsFirst ? ' nulls first' : ' nulls last'}`)
    return this
  }
  limit(n) { this.limitN = Math.max(0, Math.floor(Number(n))); return this }
  range(from, to) { this.offsetN = from; this.limitN = to - from + 1; return this }
  maybeSingle() { this.singleMode = 'maybe'; return this }
  single() { this.singleMode = 'one'; return this }
  // eslint-disable-next-line class-methods-use-this
  returns() { return this }
  abortSignal() { return this }

  where(params, alias = null) {
    if (!this.filters.length) return ''
    const parts = this.filters.map(([c, op, v, neg]) =>
      (c === '$or' ? `(${parseLogic(op, params, 'or', alias)})` : condition(c, op, v, params, neg, alias)))
    return ` where ${parts.join(' and ')}`
  }

  async compile(run) {
    const t = `public.${qi(this.table)}`
    const params = []
    if (this.action === 'select') {
      const where = this.where(params, 't0')
      if (this.head) return { text: `select count(*)::int as count from ${t} t0${where}`, params, countOnly: true }
      const cols = await compileSelect(run, this.table, 't0', this.columns)
      const ordered = this.orders.length ? ` order by ${this.orders.map((o) => `t0.${o}`).join(', ')}` : ''
      const text = `select ${cols} from ${t} t0${where}${ordered}${this.limitN != null ? ` limit ${this.limitN}` : ''}${this.offsetN ? ` offset ${this.offsetN}` : ''}`
      const countText = this.countMode ? `select count(*)::int as count from ${t} t0${where}` : null
      return { text, params, countText, countParams: this.countMode ? params.slice() : null }
    }

    const ret = async (sql) => {
      if (!this.returning) return { text: sql, params }
      const cols = await compileSelect(run, this.table, 't0', this.returning)
      return { text: `with _w as (${sql} returning *) select ${cols} from _w t0`, params }
    }

    if (this.action === 'delete') return ret(`delete from ${t}${this.where(params)}`)

    const columns = await columnsOf(run, this.table)
    const value = (col, v) => {
      const info = columns.get(col)
      params.push(info?.json && v !== null ? JSON.stringify(v) : v)
      return info ? `$${params.length}::${info.type}` : `$${params.length}`
    }

    if (this.action === 'update') {
      const entries = Object.entries(this.values ?? {}).filter(([, v]) => v !== undefined)
      if (!entries.length) throw dbError('PGRST100', 'update() with nothing to change')
      const sets = entries.map(([c, v]) => `${qi(c)} = ${value(c, v)}`).join(', ')
      return ret(`update ${t} set ${sets}${this.where(params)}`)
    }

    // insert / upsert
    const rows = Array.isArray(this.values) ? this.values : [this.values]
    if (!rows.length) throw dbError('PGRST100', 'insert() with no rows')
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))]
    const tuples = rows.map((r) => `(${keys.map((k) => (r[k] === undefined ? 'default' : value(k, r[k]))).join(', ')})`)
    let sql = keys.length
      ? `insert into ${t} (${keys.map(qi).join(', ')}) values ${tuples.join(', ')}`
      : `insert into ${t} default values`
    if (this.action === 'upsert') {
      const target = this.opts.onConflict
        ? String(this.opts.onConflict).split(',').map((s) => s.trim()).filter(Boolean)
        : await primaryKeyOf(run, this.table)
      const updates = keys.filter((k) => !target.includes(k))
      sql += ` on conflict (${target.map(qi).join(', ')}) `
      sql += this.opts.ignoreDuplicates || !updates.length
        ? 'do nothing'
        : `do update set ${updates.map((k) => `${qi(k)} = excluded.${qi(k)}`).join(', ')}`
    } else if (this.opts?.onConflict && this.opts?.ignoreDuplicates) {
      sql += ` on conflict do nothing`
    }
    return ret(sql)
  }

  async execute() {
    try {
      const out = await this.db.withRunner(async (run) => {
        const q = await this.compile(run)
        const res = await run(q.text, q.params)
        if (q.countOnly) return { data: null, count: res.rows[0]?.count ?? 0 }
        let count = null
        if (q.countText) count = (await run(q.countText, q.countParams)).rows[0]?.count ?? 0
        else if (this.countMode) count = res.rowCount
        const write = this.action !== 'select'
        if (write && !this.returning) return { data: null, count }
        return { data: res.rows, count }
      })
      return this.shape(out)
    } catch (err) {
      return { data: null, error: asError(err), count: null, status: 400 }
    }
  }

  shape({ data, count }) {
    if (!this.singleMode || data == null) return { data, error: null, count, status: 200 }
    if (data.length > 1 || (this.singleMode === 'one' && data.length === 0)) {
      return {
        data: null, count, status: 406,
        error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${data.length} rows`, hint: null },
      }
    }
    return { data: data[0] ?? null, error: null, count, status: 200 }
  }

  then(resolve, reject) { return this.execute().then(resolve, reject) }
  catch(reject) { return this.execute().catch(reject) }
  finally(fn) { return this.execute().finally(fn) }
}

// ── functions (rpc) ──────────────────────────────────────────────────────────

async function callFunction(run, name, args = {}) {
  const given = Object.keys(args ?? {}).filter((k) => args[k] !== undefined)
  const all = await functionsNamed(run, qi(name).slice(1, -1))
  const fits = all.filter((f) => given.every((k) => f.inputs.includes(k)) && f.nargs - f.ndefaults <= given.length)
  const fn = fits.find((f) => f.inputs.length === given.length) ?? fits[0]
  if (!fn) {
    throw dbError('PGRST202', `Could not find the function public.${name}(${given.join(', ')}) in the schema cache`)
  }
  const params = []
  const argSql = given.map((k) => {
    const type = fn.argtypes[fn.inputs.indexOf(k)]
    const v = args[k]
    params.push((type === 'json' || type === 'jsonb') && v !== null ? JSON.stringify(v) : v)
    return `${qi(k)} => $${params.length}::${type}`
  }).join(', ')
  const call = `public.${qi(name)}(${argSql})`
  const rowShaped = fn.rettyptype === 'c' || fn.rettypname === 'record'
  if (fn.rettypname === 'void') { await run(`select ${call}`, params); return null }
  if (rowShaped) {
    const { rows } = await run(`select * from ${call}`, params)
    return fn.retset ? rows : rows[0] ?? null
  }
  const { rows } = await run(`select ${call} as v`, params)
  return fn.retset ? rows.map((r) => r.v) : rows[0]?.v ?? null
}

class RpcCall {
  constructor(db, name, args) { this.db = db; this.name = name; this.args = args; this.singleMode = null }
  maybeSingle() { this.singleMode = 'maybe'; return this }
  single() { this.singleMode = 'one'; return this }
  async execute() {
    try {
      let data = await this.db.withRunner((run) => callFunction(run, this.name, this.args))
      if (this.singleMode && Array.isArray(data)) data = data[0] ?? null
      return { data, error: null, status: 200 }
    } catch (err) {
      return { data: null, error: asError(err), status: 400 }
    }
  }
  then(resolve, reject) { return this.execute().then(resolve, reject) }
  catch(reject) { return this.execute().catch(reject) }
}

// ── the client ───────────────────────────────────────────────────────────────

/**
 * A client over the pool. asUser(id) gives one whose every call runs in its own
 * transaction with request.jwt.claim.sub set, so SQL functions that ask
 * auth.uid() (supabase/aws/rds-compat.sql) see that user, as they did when the
 * app called them directly.
 */
/** True when an error means the connection itself is unusable (not a SQL error). */
function connectionBroken(err) {
  const code = String(err?.code ?? '')
  return !/^[0-9A-Z]{5}$/.test(code) || /^(08|57P|53|58)/.test(code)
}

export function pgClient(poolRef = pgPool(), userId = null) {
  if (!poolRef) return null
  const runOn = (target) => (text, params) => target.query(text, params)
  const client = {
    pool: poolRef,
    userId,
    // One pooled connection per call. A plain SQL error leaves the connection
    // usable, so it goes back to the pool; only a broken one is thrown away.
    async withRunner(fn) {
      const conn = await poolRef.connect()
      let failure
      try {
        if (!userId) return await fn(runOn(conn))
        await conn.query('begin')
        await conn.query(
          `select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true),
                  set_config('request.jwt.claims', $2, true)`,
          [userId, JSON.stringify({ sub: userId, role: 'authenticated' })])
        const out = await fn(runOn(conn))
        await conn.query('commit')
        return out
      } catch (err) {
        failure = err
        if (userId) await conn.query('rollback').catch((e) => { failure = e })
        throw err
      } finally {
        conn.release(failure && connectionBroken(failure) ? failure : undefined)
      }
    },
    from: (table) => new Query(client, table),
    rpc: (name, args) => new RpcCall(client, name, args),
    asUser: (id) => pgClient(poolRef, id),
    /** Raw SQL, for the few places that need it. Throws on error. */
    query: (text, params) => client.withRunner((run) => run(text, params)),
  }
  return client
}

/** For tests: compile a query without a database (no embeds, no writes needing column types). */
export async function compileForTest(build) {
  const fake = { withRunner: () => { throw new Error('no database in tests') } }
  const q = build({ from: (t) => new Query(fake, t) })
  return q.compile(async () => ({ rows: [] }))
}
