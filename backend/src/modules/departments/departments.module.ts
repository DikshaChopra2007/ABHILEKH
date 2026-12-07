// Departments module (BACKEND_DESIGN §2; API_DESIGN §6): departments,
// memberships and their history. Phase 6, M5.
import { Module } from '@nestjs/common';
import { DepartmentsController } from './departments.controller';
import { DepartmentsService } from './departments.service';
import { MembershipsService } from './memberships.service';

@Module({ controllers: [DepartmentsController], providers: [DepartmentsService, MembershipsService], exports: [DepartmentsService, MembershipsService] })
export class DepartmentsModule {}
