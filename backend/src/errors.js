import { isValidDate } from './rules.js';

export class ApiError extends Error {
  constructor(status, error, message) {
    super(message);
    this.status = status;
    this.error = error;
  }
}

export const badRequest = (message, error = 'validation_error') => new ApiError(400, error, message);
export const unauthorized = (message = 'Bitte melden Sie sich an.') => new ApiError(401, 'unauthorized', message);
export const forbidden = (message = 'Für diese Aktion fehlt Ihnen die Berechtigung.') => new ApiError(403, 'forbidden', message);
export const notFound = (message = 'Der Datensatz wurde nicht gefunden.') => new ApiError(404, 'not_found', message);
export const conflict = (error, message) => new ApiError(409, error, message);

// Field names in German, for validation messages.
const LABELS = {
  username: 'Benutzername', password: 'Passwort', display_name: 'Anzeigename', role: 'Rolle',
  personnel_no: 'Personalnummer', first_name: 'Vorname', last_name: 'Nachname',
  birth_date: 'Geburtsdatum', department: 'Abteilung', entry_date: 'Eintrittsdatum',
  exit_date: 'Austrittsdatum', occasion_code: 'Anlass', start_date: 'Beginn', end_date: 'Ende',
  note: 'Notiz', offered_on: 'Angebotsdatum', response: 'Antwort', responded_on: 'Antwortdatum',
  performed_on: 'Datum der Vorsorge', physician_name: 'Name der Ärztin / des Arztes',
  certificate_issued: 'Bescheinigung ausgestellt', next_due_on: 'Nächster Termin',
  correction_reason: 'Korrekturgrund', legal_hold: 'Aufbewahrungssperre', reason: 'Begründung',
  dry_run: 'Probelauf', from: 'Von', to: 'Bis', limit: 'Limit',
};
const label = (f) => LABELS[f] ?? f;

export function body(req) {
  const b = req.body;
  if (b == null) return {};
  if (typeof b !== 'object' || Array.isArray(b)) throw badRequest('Der Inhalt der Anfrage muss ein JSON-Objekt sein.');
  return b;
}

export function reqString(b, f, { max = 200 } = {}) {
  const v = b[f];
  if (typeof v !== 'string' || v.trim() === '') throw badRequest(`Das Feld „${label(f)}“ ist erforderlich.`);
  if (v.length > max) throw badRequest(`Das Feld „${label(f)}“ ist zu lang (höchstens ${max} Zeichen).`);
  return v.trim();
}

export function optString(b, f, { max = 1000 } = {}) {
  const v = b[f];
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw badRequest(`Das Feld „${label(f)}“ muss ein Text sein.`);
  if (v.length > max) throw badRequest(`Das Feld „${label(f)}“ ist zu lang (höchstens ${max} Zeichen).`);
  return v.trim();
}

export function reqDate(b, f) {
  const v = b[f];
  if (v == null || v === '') throw badRequest(`Das Feld „${label(f)}“ ist erforderlich.`);
  if (!isValidDate(v)) throw badRequest(`Das Feld „${label(f)}“ muss ein Datum im Format JJJJ-MM-TT sein.`);
  return v;
}

export function optDate(b, f) {
  const v = b[f];
  if (v == null || v === '') return null;
  if (!isValidDate(v)) throw badRequest(`Das Feld „${label(f)}“ muss ein Datum im Format JJJJ-MM-TT sein.`);
  return v;
}

export function reqBool(b, f) {
  const v = b[f];
  if (typeof v !== 'boolean') throw badRequest(`Das Feld „${label(f)}“ muss wahr oder falsch sein.`);
  return v;
}

export function reqEnum(b, f, values) {
  const v = b[f];
  if (!values.includes(v)) throw badRequest(`Das Feld „${label(f)}“ hat einen ungültigen Wert.`);
  return v;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(v) {
  if (!UUID_RE.test(String(v))) throw notFound();
  return v;
}
