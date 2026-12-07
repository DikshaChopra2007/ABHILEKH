// B-AUTH-U: authentication building blocks without network or database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthenticationError } from '../../src/platform/common/errors/domain-error';
import { loadConfig } from '../../src/platform/config/app-config';
import { sanitizeMetadata } from '../../src/security/audit/audit.service';
import { DenialWindow } from '../../src/security/auth/denial-window';
import { TokenVerifier } from '../../src/security/auth/token-verifier.service';
import { splitName } from '../../src/modules/users/user-provisioning.service';

const S3 = { S3_ACCESS_KEY: 'APPKEY00000000000000', S3_SECRET_KEY: 'unit-test-secret-value' };

test('B-AUTH-U01 Authorization header parsing: missing, wrong scheme, malformed, oversized', () => {
  const code = (h: string | undefined) => { try { TokenVerifier.extract(h); return 'OK'; } catch (e) { return (e as AuthenticationError).code; } };
  assert.equal(code(undefined), 'AUTH_TOKEN_MISSING');
  assert.equal(code(''), 'AUTH_TOKEN_MISSING');
  assert.equal(code('Basic dXNlcjpwYXNz'), 'AUTH_TOKEN_MISSING');
  assert.equal(code('Bearer'), 'AUTH_TOKEN_MISSING');
  assert.equal(code('Bearer not-a-jwt'), 'AUTH_TOKEN_INVALID');
  assert.equal(code('Bearer a.b.c d.e.f'), 'AUTH_TOKEN_INVALID', 'two tokens');
  assert.equal(code('Bearer a.b.'), 'AUTH_TOKEN_INVALID', 'empty signature (alg none) is refused at parse time');
  assert.equal(code(`Bearer ${'a'.repeat(9000)}.b.c`), 'AUTH_TOKEN_INVALID');
  assert.equal(TokenVerifier.extract('Bearer aaa.bbb.ccc'), 'aaa.bbb.ccc');
});

test('B-AUTH-U02 401 responses carry RFC 6750 WWW-Authenticate; the failed check is internal only', () => {
  const missing = new AuthenticationError('AUTH_TOKEN_MISSING', 'absent');
  const invalid = new AuthenticationError('AUTH_TOKEN_INVALID', 'signature');
  assert.equal(missing.httpStatus, 401);
  assert.equal(missing.responseHeaders?.['WWW-Authenticate'], 'Bearer realm="abhilekh"');
  assert.match(invalid.responseHeaders!['WWW-Authenticate'], /error="invalid_token"/);
  assert.ok(!invalid.safeDetail!.includes('signature'), 'the client is not told which check failed');
});

test('B-AUTH-U03 denial window: one record per key per minute, then the suppressed count', () => {
  const w = new DenialWindow(60_000, 3);
  assert.deepEqual(w.hit('ip|X', 0), { record: true, suppressedSincePrevious: 0 });
  for (let i = 1; i <= 4; i++) assert.equal(w.hit('ip|X', i * 1000).record, false);
  assert.equal(w.hit('ip|Y', 5000).record, true, 'another reason is a separate key');
  assert.deepEqual(w.hit('ip|X', 61_000), { record: true, suppressedSincePrevious: 4 });
  w.hit('a', 62_000); w.hit('b', 62_000); w.hit('c', 62_000);
  assert.equal(w.hit('ip|X', 63_000).record, true, 'bounded: the oldest key was evicted');
});

test('B-AUTH-U04 audit metadata is allow-listed per action, truncated, and primitive-only', () => {
  const m = sanitizeMetadata('auth.token_rejected', { check: 'signature', token: 'eyJ.secret.sig', password: 'x', suppressedSincePrevious: 3, nested: { a: 1 } });
  assert.deepEqual(m, { check: 'signature', suppressedSincePrevious: 3 });
  const long = sanitizeMetadata('user.deactivate', { reason: 'r'.repeat(900) }) as { reason: string };
  assert.equal(long.reason.length, 500);
  assert.equal(sanitizeMetadata('auth.login', { anything: 1 }), undefined);
  // Phase 6 audit fix: null before/after values are recorded; undefined and objects are not.
  assert.deepEqual(sanitizeMetadata('user.update', { primaryDepartmentBefore: null, primaryDepartmentAfter: 'd', fields: undefined, self: { x: 1 } }), { primaryDepartmentBefore: null, primaryDepartmentAfter: 'd' });
});

test('B-AUTH-U05 OIDC configuration: defaults, admin base derived from the issuer, production rules', () => {
  const c = loadConfig({ ...S3, APP_ENV: 'development', DATABASE_URL: 'postgresql://u:p@h/db', OIDC_ISSUER: 'http://localhost:8080/realms/abhilekh' });
  assert.deepEqual({ aud: c.oidc.audience, azp: c.oidc.allowedAzp, base: c.oidc.admin.baseUrl, realm: c.oidc.admin.realm, id: c.oidc.admin.clientId },
    { aud: 'abhilekh-api', azp: ['abhilekh-web'], base: 'http://localhost:8080', realm: 'abhilekh', id: 'abhilekh-backend-admin' });
  assert.throws(() => loadConfig({ ...S3, DATABASE_URL: 'postgresql://u:p@h/db', OIDC_ISSUER: 'http://localhost:8080/no-realm' }), /OIDC_ISSUER/);
  assert.throws(
    () => loadConfig({ ...S3, APP_ENV: 'production', S3_ENDPOINT: 'https://s3.example.test', DATABASE_URL: 'postgresql://u:p@h/db', OIDC_ISSUER: 'https://id.example.test/realms/abhilekh' }),
    (e: Error) => /KC_BACKEND_ADMIN_CLIENT_SECRET: required in production/.test(e.message),
  );
});

test('B-AUTH-U06 full name → Keycloak first/last name', () => {
  assert.deepEqual(splitName('Asha Rani Verma'), { firstName: 'Asha Rani', lastName: 'Verma' });
  assert.deepEqual(splitName('  Verma  '), { firstName: 'Verma', lastName: 'Verma' });
});
