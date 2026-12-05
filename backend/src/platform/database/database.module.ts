import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

// TransactionRunner and Prisma error mapping (BACKEND_DESIGN §6) are added
// with the first module that writes data (Phase 5).
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DatabaseModule {}
