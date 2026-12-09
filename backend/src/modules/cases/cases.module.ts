// Cases module (BACKEND_DESIGN §2; API_DESIGN §5, §7). Phase 7: cases, case categories,
// and from M3 case membership and history.
import { Module } from '@nestjs/common';
import { CaseCategoriesService } from './case-categories.service';
import { CaseMembersService } from './case-members.service';
import { CaseCategoriesController, CasesController } from './cases.controller';
import { CasesService } from './cases.service';

@Module({ controllers: [CasesController, CaseCategoriesController], providers: [CasesService, CaseCategoriesService, CaseMembersService], exports: [CasesService] })
export class CasesModule {}
