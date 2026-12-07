import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ActorResolver } from './actor-resolver.service';
import { AuthController } from './auth.controller';
import { ActorGuard, JwtAuthGuard } from './auth.guards';
import { AuthSessionService } from './auth-session.service';
import { TokenVerifier } from './token-verifier.service';
import { PermissionGuard } from '../authorization/permission.guard';
import { RoleCatalogueCheck } from '../authorization/role-catalogue.check';

@Module({
  controllers: [AuthController],
  providers: [
    TokenVerifier,
    ActorResolver,
    AuthSessionService,
    RoleCatalogueCheck,
    // Order matters: authentication, actor resolution, then permission (BACKEND_DESIGN §7).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ActorGuard },
    { provide: APP_GUARD, useClass: PermissionGuard }, // deny by default (P-12)
  ],
  exports: [TokenVerifier],
})
export class AuthModule {}
