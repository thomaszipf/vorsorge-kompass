import crypto from 'node:crypto';
import fs from 'node:fs';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { formatAuditRow, verifyAll, appendAudit } from './audit.js';
import { ROLES, SESSION_COOKIE, SESSION_HOURS, dummyVerify, hashPassword, publicUser, verifyPassword } from './auth.js';
import { withTx } from './db.js';
import {
  ApiError, badRequest, body, forbidden, notFound, optDate, optString, reqBool, reqDate, reqEnum, reqString,
  unauthorized, uuidParam,
} from './errors.js';
import { renderRecordHtml } from './record-html.js';
import { addDays, compareObligations, isValidDate, summarize, todayIn } from './rules.js';
import * as store from './store.js';

const ANY = 'any';
const ALL_ROLES = ROLES;

/**
 * Builds the Fastify app. Options:
 *   pool       pg.Pool (required)
 *   appNow     fixed "today" (APP_NOW) or undefined
 *   now        function returning today as YYYY-MM-DD (tests); overrides appNow
 *   sessionSecret  cookie signing secret
 *   staticDir  directory of the frontend, served at /
 */
export function buildApp({ pool, appNow, now, sessionSecret, staticDir, logger = false } = {}) {
  const today = now ?? (() => todayIn(appNow));
  const app = Fastify({ logger, bodyLimit: 1_048_576 });
  const secret = sessionSecret || crypto.randomBytes(32).toString('hex');

  app.register(cookie, { secret });

  if (staticDir && fs.existsSync(staticDir)) {
    app.register(fastifyStatic, { root: staticDir, index: ['index.html'], wildcard: true });
  }

  // ------------------------------------------------------------ errors

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send({ error: err.error, message: err.message });
    }
    if (err.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send({ error: 'unsupported_media_type', message: 'Bitte senden Sie JSON (Content-Type: application/json).' });
    }
    if (err.statusCode === 400 || err.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || err instanceof SyntaxError) {
      return reply.code(400).send({ error: 'invalid_json', message: 'Der Inhalt der Anfrage ist kein gültiges JSON.' });
    }
    if (err.statusCode === 413) {
      return reply.code(413).send({ error: 'payload_too_large', message: 'Die Anfrage ist zu groß.' });
    }
    if (err.code === '23505') {
      return reply.code(409).send({ error: 'conflict', message: 'Der Eintrag kollidiert mit einem bestehenden Datensatz.' });
    }
    if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
      return reply.code(400).send({ error: 'validation_error', message: 'Die Angaben sind ungültig.' });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal_error', message: 'Interner Fehler. Bitte versuchen Sie es später erneut.' });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: 'not_found', message: 'Diese Adresse gibt es nicht.' });
  });

  // ------------------------------------------------------------ auth

  async function loadSession(req) {
    const raw = req.cookies?.[SESSION_COOKIE];
    if (!raw) return null;
    const un = req.unsignCookie(raw);
    if (!un.valid || !/^[0-9a-f-]{36}$/i.test(un.value)) return null;
    const { rows } = await pool.query(
      `SELECT s.id AS session_id, u.id, u.username, u.display_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.expires_at > now() AND u.active`, [un.value]);
    return rows[0] ?? null;
  }

  /** Route guard. roles: 'any' (every known role) or a list. Unknown roles always get 403. */
  function guard(roles) {
    return async (req) => {
      const user = await loadSession(req);
      if (!user) throw unauthorized();
      req.user = user;
      if (!ALL_ROLES.includes(user.role)) throw forbidden();
      if (roles !== ANY && !roles.includes(user.role)) throw forbidden();
    };
  }

  const route = (method, url, roles, handler) => {
    app.route({ method, url, preHandler: roles === null ? undefined : guard(roles), handler });
  };

  // ------------------------------------------------------------ public

  route('GET', '/api/health', null, async (req, reply) => {
    try {
      await pool.query('SELECT 1');
      return { ok: true, db: true };
    } catch {
      return reply.code(503).send({ ok: false, db: false });
    }
  });

  route('POST', '/api/login', null, async (req, reply) => {
    const b = body(req);
    const username = typeof b.username === 'string' ? b.username.trim() : '';
    const password = typeof b.password === 'string' ? b.password : '';
    if (!username || !password) throw badRequest('Bitte Benutzername und Passwort angeben.');
    const { rows } = await pool.query('SELECT * FROM users WHERE username = $1 AND active', [username]);
    const user = rows[0];
    const ok = user ? await verifyPassword(password, user.password_hash) : await dummyVerify(password);
    if (!ok) throw new ApiError(401, 'invalid_credentials', 'Benutzername oder Passwort ist falsch.');
    const session = await withTx(pool, async (client) => {
      const s = await client.query(
        `INSERT INTO sessions (user_id, expires_at) VALUES ($1, now() + make_interval(hours => $2)) RETURNING id`,
        [user.id, SESSION_HOURS]);
      await appendAudit(client, { actorId: user.id, action: 'auth.login', entity: 'user', entityId: user.id, payload: {} });
      return s.rows[0];
    });
    reply.setCookie(SESSION_COOKIE, session.id, {
      path: '/', httpOnly: true, sameSite: 'strict', signed: true, maxAge: SESSION_HOURS * 3600,
      secure: process.env.COOKIE_SECURE === 'true',
    });
    return { user: publicUser(user) };
  });

  route('POST', '/api/logout', null, async (req, reply) => {
    const user = await loadSession(req);
    if (user) {
      await withTx(pool, async (client) => {
        await client.query('DELETE FROM sessions WHERE id = $1', [user.session_id]);
        await appendAudit(client, { actorId: user.id, action: 'auth.logout', entity: 'user', entityId: user.id, payload: {} });
      });
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  route('GET', '/api/me', ANY, async (req) => ({ user: publicUser(req.user) }));

  // ------------------------------------------------------------ planning views

  async function allObligations(t) {
    const data = await store.loadPlanningData(pool);
    const perEmployee = data.employees.map((e) => ({ employee: e, obligations: store.obligationsFor(data, e, t) }));
    return { data, perEmployee };
  }

  route('GET', '/api/dashboard', ALL_ROLES, async () => {
    const t = today();
    const { data, perEmployee } = await allObligations(t);
    const all = perEmployee.flatMap((p) => p.obligations).sort(compareObligations);
    const blocked = perEmployee
      .map((p) => ({ employee: store.employeeOut(p.employee), occasions: p.obligations.filter((o) => o.blocking) }))
      .filter((b) => b.occasions.length > 0);
    const lists = store.dashboardLists(all, store.pendingOfferGroups(data));
    return {
      counts: {
        employees: perEmployee.filter((p) => !p.employee.exit_date || p.employee.exit_date > t).length,
        overdue: lists.overdue.length,
        due_soon: lists.due_soon.length,
        blocked: blocked.length,
        offers_pending: lists.offers_pending,
      },
      overdue: lists.overdue,
      due_soon: lists.due_soon,
      offered: lists.offered,
      blocked,
    };
  });

  route('GET', '/api/occasions', ANY, async () => ({ items: await store.listOccasions(pool) }));

  route('GET', '/api/plan', ANY, async (req) => {
    const t = today();
    const q = req.query ?? {};
    for (const f of ['from', 'to']) {
      if (q[f] != null && q[f] !== '' && !isValidDate(q[f])) {
        throw badRequest(`Der Parameter „${f}“ muss ein Datum im Format JJJJ-MM-TT sein.`);
      }
    }
    const from = q.from || null;
    const to = q.to || addDays(t, 365);
    if (from && from > to) throw badRequest('„from“ liegt nach „to“.');
    const { perEmployee } = await allObligations(t);
    // Without `from`, overdue obligations (due before today) are part of the plan.
    const items = perEmployee.flatMap((p) => p.obligations)
      .filter((o) => o.due_on != null && o.due_on <= to && (from ? o.due_on >= from : true))
      .sort(compareObligations);
    return { items };
  });

  // ------------------------------------------------------------ employees

  route('GET', '/api/employees', ANY, async (req) => {
    const t = today();
    const q = String(req.query?.q ?? '').trim().toLowerCase();
    const { perEmployee } = await allObligations(t);
    const items = perEmployee
      .filter(({ employee: e }) => !q || [e.personnel_no, e.first_name, e.last_name, `${e.first_name} ${e.last_name}`, e.department]
        .some((v) => String(v ?? '').toLowerCase().includes(q)))
      .map(({ employee, obligations }) => ({ ...store.employeeOut(employee), ...summarize(obligations) }));
    return { items };
  });

  route('POST', '/api/employees', ['hr', 'admin'], async (req, reply) => {
    const b = body(req);
    const data = {
      personnel_no: reqString(b, 'personnel_no', { max: 40 }),
      first_name: reqString(b, 'first_name', { max: 100 }),
      last_name: reqString(b, 'last_name', { max: 100 }),
      birth_date: optDate(b, 'birth_date'),
      department: reqString(b, 'department', { max: 100 }),
      entry_date: reqDate(b, 'entry_date'),
    };
    const emp = await withTx(pool, (c) => store.createEmployee(c, req.user.id, data));
    return reply.code(201).send(store.employeeOut(emp));
  });

  route('GET', '/api/employees/:id', ANY, async (req) => {
    uuidParam(req.params.id);
    return store.employeeDetail(pool, req.params.id, today());
  });

  route('PATCH', '/api/employees/:id', ['hr', 'admin'], async (req) => {
    uuidParam(req.params.id);
    const b = body(req);
    const changes = {};
    if ('department' in b) changes.department = reqString(b, 'department', { max: 100 });
    if ('exit_date' in b) changes.exit_date = optDate(b, 'exit_date');
    if (!Object.keys(changes).length) throw badRequest('Bitte Abteilung oder Austrittsdatum angeben.');
    changes.reason = optString(b, 'reason', { max: 1000 });
    const emp = await withTx(pool, (c) => store.updateEmployee(c, req.user.id, req.params.id, changes));
    return store.employeeOut(emp);
  });

  route('POST', '/api/employees/:id/correct', ['hr', 'admin'], async (req) => {
    uuidParam(req.params.id);
    const b = body(req);
    const changes = {};
    if ('personnel_no' in b) changes.personnel_no = reqString(b, 'personnel_no', { max: 40 });
    if ('first_name' in b) changes.first_name = reqString(b, 'first_name', { max: 100 });
    if ('last_name' in b) changes.last_name = reqString(b, 'last_name', { max: 100 });
    if ('birth_date' in b) changes.birth_date = optDate(b, 'birth_date');
    if ('entry_date' in b) changes.entry_date = reqDate(b, 'entry_date');
    const reason = reqString(b, 'reason', { max: 1000 });
    if (!Object.keys(changes).length) {
      throw badRequest('Bitte mindestens ein Feld angeben: Personalnummer, Vorname, Nachname, Geburtsdatum oder Eintrittsdatum.');
    }
    const emp = await withTx(pool, (c) => store.correctEmployee(c, req.user.id, req.params.id, changes, reason));
    return store.employeeOut(emp);
  });

  function exposureBody(b) {
    return {
      occasion_code: reqString(b, 'occasion_code', { max: 100 }),
      start_date: reqDate(b, 'start_date'),
      note: optString(b, 'note', { max: 500 }),
    };
  }

  route('POST', '/api/employees/:id/rehire', ['hr', 'admin'], async (req) => {
    uuidParam(req.params.id);
    const b = body(req);
    const list = b.exposures ?? [];
    if (!Array.isArray(list) || list.length > 50) throw badRequest('„exposures“ muss eine Liste sein (höchstens 50 Einträge).');
    const data = {
      rehire_date: reqDate(b, 'rehire_date'),
      reason: optString(b, 'reason', { max: 1000 }),
      exposures: list.map((x) => exposureBody(x && typeof x === 'object' ? x : {})),
    };
    const r = await withTx(pool, (c) => store.rehireEmployee(c, req.user.id, req.params.id, data));
    return { employee: store.employeeOut(r.employee), exposures: r.exposures };
  });

  route('POST', '/api/employees/:id/exposures', ['hr', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const data = exposureBody(body(req));
    const x = await withTx(pool, (c) => store.addExposure(c, req.user.id, req.params.id, data));
    return reply.code(201).send(x);
  });

  route('POST', '/api/exposures/:id/end', ['hr', 'admin'], async (req) => {
    uuidParam(req.params.id);
    const endDate = reqDate(body(req), 'end_date');
    return withTx(pool, (c) => store.endExposure(c, req.user.id, req.params.id, endDate));
  });

  route('POST', '/api/exposures/:id/reopen', ['hr', 'admin'], async (req) => {
    uuidParam(req.params.id);
    const reason = reqString(body(req), 'reason', { max: 1000 });
    return withTx(pool, (c) => store.reopenExposure(c, req.user.id, req.params.id, reason));
  });

  route('POST', '/api/exposures/:id/correct', ['hr', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const b = body(req);
    const data = {
      ...exposureBody(b),
      end_date: optDate(b, 'end_date'),
      correction_reason: reqString(b, 'correction_reason', { max: 1000 }),
    };
    const x = await withTx(pool, (c) => store.correctExposure(c, req.user.id, req.params.id, data));
    return reply.code(201).send(x);
  });

  route('POST', '/api/exposures/:id/void', ['hr', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const reason = reqString(body(req), 'reason', { max: 1000 });
    const v = await withTx(pool, (c) => store.voidExposure(c, req.user.id, req.params.id, reason));
    return reply.code(201).send(v);
  });

  route('POST', '/api/employees/:id/offers', ['hr', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const b = body(req);
    const data = { occasion_code: reqString(b, 'occasion_code', { max: 100 }), offered_on: reqDate(b, 'offered_on') };
    const o = await withTx(pool, (c) => store.createOffer(c, req.user.id, req.params.id, data, today()));
    return reply.code(201).send(o);
  });

  route('POST', '/api/offers/:id/response', ['hr', 'physician', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const b = body(req);
    const data = { response: reqEnum(b, 'response', ['accepted', 'declined']), responded_on: reqDate(b, 'responded_on') };
    const o = await withTx(pool, (c) => store.respondOffer(c, req.user.id, req.params.id, data, today()));
    return reply.code(201).send(o);
  });

  route('POST', '/api/offers/:id/correct', ['hr', 'physician', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const b = body(req);
    const data = {
      response: reqEnum(b, 'response', ['accepted', 'declined']),
      responded_on: reqDate(b, 'responded_on'),
      correction_reason: reqString(b, 'correction_reason', { max: 1000 }),
    };
    const o = await withTx(pool, (c) => store.correctOfferResponse(c, req.user.id, req.params.id, data, today()));
    return reply.code(201).send(o);
  });

  route('POST', '/api/offers/:id/void', ['hr', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const reason = reqString(body(req), 'reason', { max: 1000 });
    const r = await withTx(pool, (c) => store.voidOffer(c, req.user.id, req.params.id, reason));
    return reply.code(201).send(r);
  });

  function checkBody(b) {
    return {
      occasion_code: reqString(b, 'occasion_code', { max: 100 }),
      performed_on: reqDate(b, 'performed_on'),
      physician_name: reqString(b, 'physician_name', { max: 200 }),
      certificate_issued: reqBool(b, 'certificate_issued'),
      next_due_on: optDate(b, 'next_due_on'),
    };
  }

  route('POST', '/api/employees/:id/checks', ['physician'], async (req, reply) => {
    uuidParam(req.params.id);
    const data = checkBody(body(req));
    const c = await withTx(pool, (cl) => store.recordCheck(cl, req.user.id, req.params.id, data, today()));
    return reply.code(201).send(store.decorateChecks([c])[0]);
  });

  route('POST', '/api/checks/:id/correct', ['physician'], async (req, reply) => {
    uuidParam(req.params.id);
    const b = body(req);
    const data = { ...checkBody(b), correction_reason: reqString(b, 'correction_reason', { max: 1000 }) };
    const c = await withTx(pool, (cl) => store.correctCheck(cl, req.user.id, req.params.id, data, today()));
    return reply.code(201).send(store.decorateChecks([c])[0]);
  });

  route('POST', '/api/checks/:id/void', ['physician'], async (req, reply) => {
    uuidParam(req.params.id);
    const reason = reqString(body(req), 'reason', { max: 1000 });
    const v = await withTx(pool, (cl) => store.voidCheck(cl, req.user.id, req.params.id, reason));
    return reply.code(201).send(v);
  });

  // ------------------------------------------------------------ proof

  async function buildRecord(id, t) {
    const detail = await store.employeeDetail(pool, id, t);
    const [audit, retentionUntil] = await Promise.all([
      store.auditForEmployee(pool, id),
      store.retentionUntil(pool, id),
    ]);
    return { ...detail, audit: audit.map(formatAuditRow), retention_until: retentionUntil, generated_on: t };
  }

  route('GET', '/api/employees/:id/record', ['hr', 'auditor', 'admin'], async (req, reply) => {
    uuidParam(req.params.id);
    const format = req.query?.format ?? 'json';
    if (!['json', 'html'].includes(format)) throw badRequest('Das Format muss „json“ oder „html“ sein.');
    const rec = await buildRecord(req.params.id, today());
    if (format === 'html') {
      return reply.type('text/html; charset=utf-8').send(renderRecordHtml(rec));
    }
    return rec;
  });

  route('GET', '/api/audit', ['auditor', 'admin'], async (req) => {
    const q = req.query ?? {};
    let limit = 200;
    if (q.limit != null && q.limit !== '') {
      limit = Number(q.limit);
      if (!Number.isInteger(limit) || limit < 1) throw badRequest('„limit“ muss eine positive ganze Zahl sein.');
      limit = Math.min(limit, 5000);
    }
    const params = [limit];
    let where = '';
    if (q.entity_id) {
      if (!/^[0-9a-f-]{36}$/i.test(q.entity_id)) throw badRequest('„entity_id“ ist keine gültige ID.');
      where = 'WHERE a.entity_id = $2';
      params.push(q.entity_id);
    }
    const { rows } = await pool.query(
      `SELECT a.*, u.username AS actor_username FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
       ${where} ORDER BY a.seq DESC LIMIT $1`, params);
    return { items: rows.map(formatAuditRow) };
  });

  route('GET', '/api/audit/verify', ['auditor', 'admin'], async () => verifyAll(pool));

  // ------------------------------------------------------------ retention

  route('GET', '/api/retention', ['admin', 'auditor'], async () => {
    const t = today();
    const { rows } = await pool.query(
      `SELECT id, personnel_no, first_name, last_name, exit_date, legal_hold, retention_until(id) AS retention_until
       FROM employees ORDER BY last_name, first_name, personnel_no`);
    return {
      items: rows.map((r) => ({
        employee_id: r.id,
        name: `${r.first_name} ${r.last_name}`,
        personnel_no: r.personnel_no,
        exit_date: r.exit_date,
        retention_until: r.retention_until,
        legal_hold: r.legal_hold,
        expired: r.retention_until != null && r.retention_until < t,
      })),
    };
  });

  route('POST', '/api/employees/:id/legal-hold', ['admin'], async (req) => {
    uuidParam(req.params.id);
    const b = body(req);
    const hold = reqBool(b, 'legal_hold');
    const reason = reqString(b, 'reason', { max: 1000 });
    const emp = await withTx(pool, (c) => store.setLegalHold(c, req.user.id, req.params.id, hold, reason));
    return store.employeeOut(emp);
  });

  route('POST', '/api/retention/purge', ['admin'], async (req) => {
    const b = body(req);
    const dryRun = b.dry_run === undefined ? true : reqBool(b, 'dry_run');
    const t = today();
    return withTx(pool, async (client) => {
      const { rows } = await client.query('SELECT * FROM purge_expired($1, $2)', [t, dryRun]);
      const purged = [];
      const kept = [];
      for (const r of rows) {
        if (r.legal_hold) {
          kept.push(r.employee_id);
          // DSGVO Art. 17 (3): the skip is logged, without names (compliance R19).
          if (!dryRun) {
            await appendAudit(client, {
              actorId: req.user.id, action: 'retention.purge_skipped_hold', entity: 'employee', entityId: r.employee_id,
              payload: { personnel_no: r.personnel_no, retention_until: r.retention_until },
            });
          }
        } else if (r.purged) {
          purged.push(r.employee_id);
          await appendAudit(client, {
            actorId: req.user.id, action: 'retention.purge', entity: 'employee', entityId: r.employee_id,
            payload: {
              personnel_no: r.personnel_no, retention_until: r.retention_until,
              exposures: r.exposures, offers: r.offers, checks: r.checks,
            },
          });
        } else {
          purged.push(r.employee_id); // dry run: would be purged
        }
      }
      return { dry_run: dryRun, purged, kept_under_hold: kept };
    });
  });

  // ------------------------------------------------------------ users

  route('GET', '/api/users', ['admin'], async () => {
    const { rows } = await pool.query(
      'SELECT id, username, display_name, role, active, created_at FROM users ORDER BY username');
    return { items: rows };
  });

  route('POST', '/api/users', ['admin'], async (req, reply) => {
    const b = body(req);
    const username = reqString(b, 'username', { max: 60 });
    if (!/^[a-zA-Z0-9._-]+$/.test(username)) throw badRequest('Der Benutzername darf nur Buchstaben, Ziffern, Punkt, Bindestrich und Unterstrich enthalten.');
    const display_name = reqString(b, 'display_name', { max: 120 });
    const role = reqEnum(b, 'role', ROLES);
    const password = typeof b.password === 'string' ? b.password : '';
    if (password.length < 8) throw badRequest('Das Passwort muss mindestens 8 Zeichen lang sein.');
    const password_hash = await hashPassword(password);
    const u = await withTx(pool, (c) => store.createUser(c, req.user.id, { username, display_name, role, password_hash }));
    return reply.code(201).send(u);
  });

  // Unknown /api paths: 404 in the error shape (registered last; static handles the rest).
  app.all('/api/*', async () => { throw notFound('Diese Adresse gibt es nicht.'); });

  return app;
}
