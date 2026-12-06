// TEST-ONLY: sets abhilekh_user_id on an existing Keycloak user, to simulate a
// provisioning run that created the Keycloak user but failed before the final
// database step (AUTHORIZATION_DESIGN §3, idempotent retry).
import { KC_BASE, KC_ISSUER } from './keycloak';

export async function putAttribute(kcUserId: string, appUserId: string): Promise<void> {
  const tok = await fetch(`${KC_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'abhilekh-backend-admin', client_secret: process.env.KC_BACKEND_ADMIN_CLIENT_SECRET ?? '' }),
  });
  const { access_token } = (await tok.json()) as { access_token: string };
  const h = { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' };
  const user = await (await fetch(`${KC_BASE}/admin/realms/abhilekh/users/${kcUserId}`, { headers: h })).json() as Record<string, unknown>;
  const r = await fetch(`${KC_BASE}/admin/realms/abhilekh/users/${kcUserId}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ ...user, attributes: { abhilekh_user_id: [appUserId] } }),
  });
  if (r.status !== 204) throw new Error(`set attribute: HTTP ${r.status}`);
}
