// Policy decisions (AUTHORIZATION_DESIGN §9): Allow, NotVisible (404), Forbidden
// (403), or a state conflict (409/422) — services turn them into DomainErrors.
import { ConflictError, ForbiddenError, NotVisibleError, UnprocessableError, type DomainError } from '../../platform/common/errors/domain-error';

export type Decision =
  | { readonly kind: 'ALLOW' }
  | { readonly kind: 'NOT_VISIBLE'; readonly reason: string }
  | { readonly kind: 'FORBIDDEN'; readonly reason: string }
  | { readonly kind: 'CONFLICT'; readonly reason: string }
  | { readonly kind: 'UNPROCESSABLE'; readonly reason: string };

export const ALLOW: Decision = Object.freeze({ kind: 'ALLOW' });
export const notVisible = (reason = 'NOT_FOUND'): Decision => ({ kind: 'NOT_VISIBLE', reason });
export const forbidden = (reason = 'PERMISSION_DENIED'): Decision => ({ kind: 'FORBIDDEN', reason });
export const conflict = (reason: string): Decision => ({ kind: 'CONFLICT', reason });
export const unprocessable = (reason: string): Decision => ({ kind: 'UNPROCESSABLE', reason });

const DETAILS: Record<string, string> = {
  SELF_MODIFICATION_FORBIDDEN: 'You cannot change your own roles, status or memberships.',
  ROLE_NOT_GRANTABLE: 'You are not permitted to grant or revoke this role here.',
  TARGET_IS_ADMINISTRATOR: 'This user holds an administrative role and can be managed by a Super Admin only.',
  CROSS_DEPARTMENT_USER: 'This user belongs to a department you do not administer. Only a Super Admin can do this.',
  LAST_SUPER_ADMIN: 'The last active Super Admin cannot be deactivated or lose the role.',
  NOT_ACTIVE: 'The user has not completed provisioning; this action is not available yet.',
  USER_NOT_ACTIVE: 'The user is deactivated.',
  DEPARTMENT_INACTIVE: 'The department is inactive.',
  NOT_A_MEMBER: 'The user has no active membership of this department.',
  NOT_DEACTIVATED: 'Only a deactivated user can be activated.',
  ROLE_REQUIRES_DEPARTMENT: 'Department roles need a department.',
  CASE_ROLE_FORBIDDEN: 'Your role on this case does not permit this action.',
  CASE_READ_ONLY: 'The case is closed or archived and cannot be changed.',
};

export function detailFor(reason: string): string | undefined {
  return DETAILS[reason];
}

/** The client-facing DomainError for a refusal. */
export function errorFor(d: Exclude<Decision, { kind: 'ALLOW' }>): DomainError {
  switch (d.kind) {
    case 'NOT_VISIBLE': return new NotVisibleError(d.reason);
    case 'FORBIDDEN': return new ForbiddenError(d.reason, detailFor(d.reason));
    case 'CONFLICT': return new ConflictError(d.reason, detailFor(d.reason) ?? 'The request conflicts with the current state.');
    case 'UNPROCESSABLE': return new UnprocessableError(d.reason, detailFor(d.reason) ?? 'The request cannot be processed.');
  }
}

/** Throws the DomainError for a non-ALLOW decision. */
export function enforce(d: Decision): void {
  if (d.kind !== 'ALLOW') throw errorFor(d);
}
