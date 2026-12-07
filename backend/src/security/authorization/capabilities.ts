// GET /me capabilities (API_DESIGN §3): a UI hint only, never a security
// control. Format: "p" for SELF and PLATFORM permissions, "p@<departmentId>"
// for a DEPARTMENT permission held in that department, "p@*" for an ALL cell.
// CASE permissions are decided per case and are not listed.
import { departmentsWith, hasEverywhere, hasPlatform } from './permission-matrix';
import { ALL_PERMISSIONS, PERMISSIONS } from './permissions';
import type { AuthorizationSubject } from './subject';

export function capabilitiesFor(subject: AuthorizationSubject): string[] {
  const out: string[] = [];
  for (const p of ALL_PERMISSIONS) {
    switch (PERMISSIONS[p]) {
      case 'SELF': out.push(p); break;
      case 'PLATFORM': if (hasPlatform(subject, p)) out.push(p); break;
      case 'DEPARTMENT':
        if (hasEverywhere(subject, p)) out.push(`${p}@*`);
        else for (const d of departmentsWith(subject, p).sort()) out.push(`${p}@${d}`);
        break;
      case 'CASE': break;
    }
  }
  return out.sort();
}
