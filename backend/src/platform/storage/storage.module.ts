// Object storage port (BACKEND_DESIGN §2 `storage`, AD-05). The implementation
// is the provider-neutral EvidenceStore from the storage/ package: the backend
// never constructs an S3 client itself and never sees which provider is
// configured (Q-06).
import { Global, Module } from '@nestjs/common';
import { EvidenceStore } from 'abhilekh-storage';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/app-config';

export const EVIDENCE_STORE = Symbol('EVIDENCE_STORE');

@Global()
@Module({
  providers: [
    {
      provide: EVIDENCE_STORE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new EvidenceStore(config.storage),
    },
  ],
  exports: [EVIDENCE_STORE],
})
export class StorageModule {}
