// Users module (BACKEND_DESIGN §2). Phase 5: provisioning and lifecycle
// services only. The HTTP API (/users…) needs the permission layer and is
// added in Phase 6; nothing here is reachable over HTTP yet.
import { Module } from '@nestjs/common';
import { UserProvisioningService } from './user-provisioning.service';

@Module({ providers: [UserProvisioningService], exports: [UserProvisioningService] })
export class UsersModule {}
