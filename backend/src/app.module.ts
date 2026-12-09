// Root module of the modular monolith (AD-01, BACKEND_DESIGN §2–§4).
//
//   platform/  config, common, database, storage, identity-provider, logging, health
//   security/  auth (Phase 5), audit writer (Phase 5; full module Phase 9), authorization (Phase 6)
//   modules/   users (Phase 5: services only); departments, cases, documents (Phases 6–8)
//
// Dependency rule (BACKEND_DESIGN §3): platform never imports from security
// or modules; security imports platform only; modules import platform,
// security and only the exported services of other modules.
import { Module, type DynamicModule } from '@nestjs/common';
import type { AppConfig } from './platform/config/app-config';
import { ConfigModule } from './platform/config/config.module';
import { DatabaseModule } from './platform/database/database.module';
import { HealthModule } from './platform/health/health.module';
import { IdentityProviderModule } from './platform/identity-provider/identity-provider.module';
import { LoggingModule } from './platform/logging/logging.module';
import { StorageModule } from './platform/storage/storage.module';
import { AuditModule } from './security/audit/audit.module';
import { AuthModule } from './security/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { CasesModule } from './modules/cases/cases.module';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, extraImports: DynamicModule['imports'] = []): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggingModule.forRoot(config),
        DatabaseModule,
        StorageModule,
        IdentityProviderModule,
        HealthModule,
        AuditModule,
        AuthModule, // registers the global guards: every route needs a valid token unless @Public()
        UsersModule,
        DepartmentsModule,
        CasesModule,
        ...extraImports,
      ],
    };
  }
}
