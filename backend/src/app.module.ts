// Root module of the modular monolith (AD-01, BACKEND_DESIGN §2–§4).
//
//   platform/  config, common, database, storage, logging, health   ← this phase
//   security/  auth, authorization, audit                           ← Phases 5–6
//   modules/   reference-data, users, departments, cases, documents ← Phases 5–8
//
// Dependency rule (BACKEND_DESIGN §3): platform never imports from security
// or modules; security imports platform only; modules import platform,
// security and only the exported services of other modules.
import { Module, type DynamicModule } from '@nestjs/common';
import type { AppConfig } from './platform/config/app-config';
import { ConfigModule } from './platform/config/config.module';
import { DatabaseModule } from './platform/database/database.module';
import { HealthModule } from './platform/health/health.module';
import { LoggingModule } from './platform/logging/logging.module';
import { StorageModule } from './platform/storage/storage.module';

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
        HealthModule,
        ...extraImports,
      ],
    };
  }
}
