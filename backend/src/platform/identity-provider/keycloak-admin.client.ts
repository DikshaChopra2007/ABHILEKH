// Keycloak Admin REST adapter (AUTHORIZATION_DESIGN §2.1, §3).
//
// Authenticates as the service account `abhilekh-backend-admin`
// (client-credentials grant), whose only realm-management roles are
// manage-users, view-users and query-users. The access token is cached until
// 30 s before it expires. The client secret and tokens are never logged.
//
// No call here runs inside a database transaction (BACKEND_DESIGN §9).
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/app-config';
import { IdentityProviderError, type IdentityProviderPort, type IdpUser, type NewIdpUser } from './identity-provider.port';

interface KcUser { id: string; username: string; email?: string; enabled: boolean; attributes?: Record<string, string[]> }

@Injectable()
export class KeycloakAdminClient implements IdentityProviderPort {
  private token?: { value: string; expiresAt: number };
  private readonly admin: AppConfig['oidc']['admin'];

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.admin = config.oidc.admin;
  }

  get configured(): boolean {
    return Boolean(this.admin.clientSecret);
  }

  async createUser(u: NewIdpUser): Promise<string> {
    const res = await this.call('POST', '/users', {
      username: u.username, email: u.email, emailVerified: false, firstName: u.firstName, lastName: u.lastName,
      enabled: true, attributes: { abhilekh_user_id: [u.appUserId] }, requiredActions: u.requiredActions,
    });
    if (res.status === 409) throw new IdentityProviderError('CONFLICT', 409);
    this.expect(res, 201);
    // Location: …/admin/realms/<realm>/users/<id>
    const id = res.headers.get('location')?.split('/').pop();
    if (!id) throw new IdentityProviderError('UNAVAILABLE', res.status);
    return id;
  }

  async findByAppUserId(appUserId: string): Promise<IdpUser | null> {
    const q = new URLSearchParams({ q: `abhilekh_user_id:${appUserId}`, exact: 'true', briefRepresentation: 'false', max: '2' });
    const res = await this.call('GET', `/users?${q}`);
    this.expect(res, 200);
    const users = ((await res.json()) as KcUser[]).filter((x) => x.attributes?.abhilekh_user_id?.[0] === appUserId);
    if (users.length > 1) throw new IdentityProviderError('CONFLICT');
    const [x] = users;
    return x ? { id: x.id, username: x.username, email: x.email?.toLowerCase(), enabled: x.enabled, appUserId } : null;
  }

  async setEnabled(idpUserId: string, enabled: boolean): Promise<void> {
    const res = await this.call('PUT', `/users/${encodeURIComponent(idpUserId)}`, { enabled });
    if (res.status === 404) throw new IdentityProviderError('NOT_FOUND', 404);
    this.expect(res, 204);
  }

  async logoutUser(idpUserId: string): Promise<void> {
    const res = await this.call('POST', `/users/${encodeURIComponent(idpUserId)}/logout`);
    if (res.status === 404) throw new IdentityProviderError('NOT_FOUND', 404);
    this.expect(res, 204);
  }

  async endSession(sessionId: string): Promise<void> {
    const res = await this.call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
    if (res.status === 404) return; // already gone
    this.expect(res, 204);
  }

  async updateEmail(idpUserId: string, email: string): Promise<void> {
    const res = await this.call('PUT', `/users/${encodeURIComponent(idpUserId)}`, { email, emailVerified: false });
    if (res.status === 404) throw new IdentityProviderError('NOT_FOUND', 404);
    if (res.status === 409) throw new IdentityProviderError('CONFLICT', 409);
    this.expect(res, 204);
  }

  async sendRequiredActionsEmail(idpUserId: string, actions: string[]): Promise<void> {
    const res = await this.call('PUT', `/users/${encodeURIComponent(idpUserId)}/execute-actions-email`, actions);
    if (res.status === 404) throw new IdentityProviderError('NOT_FOUND', 404);
    // Keycloak 26.8.2 answers 500 "Failed to send execute actions email: …" when the realm has no
    // mail server or sending fails (verified on the test realm, 2026-12-07). The body is read for
    // that one message and never logged. 400s (no email, user disabled) fall through to REJECTED.
    if (res.status === 500) {
      const body = await res.text().catch(() => '');
      if (/failed to send/i.test(body)) throw new IdentityProviderError('EMAIL_UNAVAILABLE', 500);
    }
    this.expect(res, 204);
  }

  private expect(res: Response, status: number): void {
    if (res.status === status) return;
    throw new IdentityProviderError(res.status >= 500 ? 'UNAVAILABLE' : 'REJECTED', res.status);
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    const url = `${this.admin.baseUrl}/admin/realms/${encodeURIComponent(this.admin.realm)}${path}`;
    const send = async () => fetch(url, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.admin.timeoutMs),
      redirect: 'error',
    });
    let res = await this.network(send);
    if (res.status === 401) { // token revoked or expired early: one fresh attempt
      this.token = undefined;
      res = await this.network(send);
    }
    return res;
  }

  private async accessToken(): Promise<string> {
    if (!this.admin.clientSecret) throw new IdentityProviderError('NOT_CONFIGURED');
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    const res = await this.network(() => fetch(`${this.admin.baseUrl}/realms/${encodeURIComponent(this.admin.realm)}/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.admin.clientId, client_secret: this.admin.clientSecret! }),
      signal: AbortSignal.timeout(this.admin.timeoutMs),
      redirect: 'error',
    }));
    if (!res.ok) throw new IdentityProviderError(res.status >= 500 ? 'UNAVAILABLE' : 'REJECTED', res.status);
    const t = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: t.access_token, expiresAt: Date.now() + Math.max(0, t.expires_in - 30) * 1000 };
    return this.token.value;
  }

  private async network(fn: () => Promise<Response>): Promise<Response> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof IdentityProviderError) throw err;
      throw new IdentityProviderError('UNAVAILABLE');
    }
  }
}
