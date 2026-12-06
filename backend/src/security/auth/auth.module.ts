import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ActorResolver } from './actor-resolver.service';
import { AuthController } from './auth.controller';
import { ActorGuard, JwtAuthGuard } from './auth.guards';
import { AuthSessionService } from './auth-session.service';
import { TokenVerifier } from './token-verifier.service';

@Module({
  controllers: [AuthController],
  providers: [
    TokenVerifier,
    ActorResolver,
    AuthSessionService,
    // Order matters: authentication, then actor resolution (BACKEND_DESIGN §7).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ActorGuard },
  ],
  exports: [TokenVerifier],
})
export class AuthModule {}
