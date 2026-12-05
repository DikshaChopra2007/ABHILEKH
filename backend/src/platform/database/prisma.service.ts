// Runtime database access (BACKEND_DESIGN §6). The Prisma schema, migrations
// and generated client live in the database/ package; this service only owns
// the client's lifecycle inside the Nest application.
//
// Connects as the restricted role abhilekh_app (DATABASE_URL). The owner role
// is never used at runtime. The connection is lazy: the app starts even while
// PostgreSQL is down, and /health/ready reports it.
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from 'abhilekh-database';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/app-config';

@Injectable()
export class PrismaService implements OnApplicationShutdown {
  readonly client: PrismaClient;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = createPrismaClient(config.database.url, { max: config.database.poolMax });
  }

  /** Connectivity probe for readiness: a trivial query as abhilekh_app. */
  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.$disconnect();
  }
}
