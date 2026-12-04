// Logged-in user and the role matrix of spec section 5 (writes only; reads are open to all roles
// unless listed here).

export const session = { user: null };

const MATRIX = {
  'employee.create': ['hr', 'admin'],
  'employee.update': ['hr', 'admin'],
  'exposure.create': ['hr', 'admin'],
  'exposure.end': ['hr', 'admin'],
  'offer.create': ['hr', 'admin'],
  'offer.respond': ['hr', 'physician', 'admin'],
  'check.create': ['physician'],
  'check.correct': ['physician'],
  'check.void': ['physician'],
  'offer.correct': ['hr', 'physician', 'admin'],
  'offer.void': ['hr', 'admin'],
  'employee.correct': ['hr', 'admin'],
  'employee.rehire': ['hr', 'admin'],
  'exposure.correct': ['hr', 'admin'],
  'exposure.reopen': ['hr', 'admin'],
  'exposure.void': ['hr', 'admin'],
  'record.view': ['hr', 'auditor', 'admin'],
  'audit.view': ['auditor', 'admin'],
  'retention.view': ['auditor', 'admin'],
  'legal_hold.set': ['admin'],
  'retention.purge': ['admin'],
  'users.manage': ['admin'],
  'admin.view': ['admin'],
};

export function can(action) {
  const role = session.user?.role;
  return !!role && (MATRIX[action] || []).includes(role);
}
