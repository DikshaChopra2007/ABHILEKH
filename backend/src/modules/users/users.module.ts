// Users module (BACKEND_DESIGN §2): provisioning and lifecycle (Phase 5), role
// assignment and the /users HTTP API (Phase 6, M6–M7).
import { Module } from '@nestjs/common';
import { RoleAssignmentService } from './role-assignment.service';
import { UserProvisioningService } from './user-provisioning.service';
import { RolesController, UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  controllers: [UsersController, RolesController],
  providers: [UserProvisioningService, RoleAssignmentService, UsersService],
  exports: [UserProvisioningService, RoleAssignmentService],
})
export class UsersModule {}
