// Policy decisions (AUTHORIZATION_DESIGN §9): Allow, NotVisible (404), Forbidden
// (403), or a state conflict (409/422) — services turn them into DomainErrors.
import { ConflictError, DomainError, ForbiddenError, NotVisibleError } from '../../platform/common/errors/domain-error';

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
};

export function detailFor(reason: string): string | undefined {
  return DETAILS[reason];
}

class UnprocessableError extends DomainError {
  constructor(code: string, detail: string) {
    super(code, 422, 'Unprocessable', detail);
  }
}

/** Throws the DomainError for a non-ALLOW decision. */
export function enforce(d: Decision): void {
  switch (d.kind) {
    case 'ALLOW': return;
    case 'NOT_VISIBLE': throw new NotVisibleError(d.reason === 'NOT_FOUND' ? undefined : d.reason);
    case 'FORBIDDEN': throw new ForbiddenError(d.reason, detailFor(d.reason));
    case 'CONFLICT': throw new ConflictError(d.reason, detailFor(d.reason) ?? 'The request conflicts with the current state.');
    case 'UNPROCESSABLE': throw new UnprocessableError(d.reason, detailFor(d.reason) ?? 'The request cannot be processed.');
  }
}
