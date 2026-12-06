import { Global, Module } from '@nestjs/common';
import { IDENTITY_PROVIDER } from './identity-provider.port';
import { KeycloakAdminClient } from './keycloak-admin.client';

@Global()
@Module({
  providers: [{ provide: IDENTITY_PROVIDER, useClass: KeycloakAdminClient }],
  exports: [IDENTITY_PROVIDER],
})
export class IdentityProviderModule {}
