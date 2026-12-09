// Canonical UUIDs (security remediation F-1/F-2/F-3, 2026-12-08; PHASE_7_M3_SECURITY_REMEDIATION_REPORT.md).
//
// PostgreSQL compares uuid values case-insensitively, and the request validators accept
// upper- and mixed-case UUIDs. Application code, though, compares ids as strings
// (rule 1 "not yourself", Map lookups by department id, repeat checks). So every UUID that
// enters from a request is put in ONE canonical form, lowercase (the form PostgreSQL
// returns), at the edge: the route-parameter pipe (UuidParamPipe), the request DTOs
// (@CanonicalUuid) and the PermissionGuard. Identity comparisons use sameId(), which
// canonicalizes both sides again (defence in depth).
//
// Only a value that IS a UUID is changed: anything else passes through untouched, so
// validation still refuses it exactly as before (no malformed value becomes valid-looking).
import { ParseUUIDPipe, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import { Transform } from 'class-transformer';

/** Any version, any case (the 8-4-4-4-12 hex form). Versions are checked by the validators. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuidShape = (v: unknown): v is string => typeof v === 'string' && UUID_SHAPE.test(v);

/** Lowercase form of a UUID; any other value is returned unchanged. */
export function canonicalUuid<T>(v: T): T {
  return (isUuidShape(v) ? v.toLowerCase() : v) as T;
}

/** Identity comparison of two ids, independent of letter case. */
export function sameId(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  return canonicalUuid(a) === canonicalUuid(b);
}

/** DTO decorator: canonicalizes a UUID-valued property before validation (pair with @IsUUID). */
export const CanonicalUuid = (): PropertyDecorator => Transform(({ value }: { value: unknown }) => canonicalUuid(value));

/** ParseUUIDPipe (same validation, same 400) that returns the canonical lowercase form. */
export class UuidParamPipe implements PipeTransform<string, Promise<string>> {
  private readonly inner: ParseUUIDPipe;
  constructor(options?: ConstructorParameters<typeof ParseUUIDPipe>[0]) {
    this.inner = new ParseUUIDPipe(options);
  }
  async transform(value: string, metadata: ArgumentMetadata): Promise<string> {
    return canonicalUuid(await this.inner.transform(value, metadata));
  }
}
