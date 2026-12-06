// TEST-ONLY module, imported by the e2e tests and never by the application.
// It exposes routes that exercise the global validation pipe and exception
// filter, because the foundation has no business endpoints yet.
import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { ConflictError } from '../../src/platform/common/errors/domain-error';
import { Public } from '../../src/platform/common/http/public.decorator';

class NestedDto {
  @IsString() @MaxLength(10)
  label!: string;
}

export class ProbeDto {
  @IsString() @MaxLength(20)
  title!: string;

  @IsInt() @Min(1) @Max(100)
  limit!: number;

  @IsOptional() @IsUUID('4')
  caseId?: string;

  @IsOptional() @ValidateNested() @Type(() => NestedDto)
  nested?: NestedDto;
}

export const SECRET_IN_ERROR = 'postgresql://abhilekh_app:do-not-leak@db.internal:5432/abhilekh';

// Public so the pipeline tests need no token; the route-coverage test excludes TEST-ONLY controllers.
@Public()
@Controller({ path: '__probe', version: '1' })
class ProbeController {
  @Post('echo')
  echo(@Body() dto: ProbeDto): { received: ProbeDto; isInstance: boolean } {
    return { received: dto, isInstance: dto instanceof ProbeDto };
  }

  @Get('crash')
  crash(): never {
    throw new Error(`database exploded at ${SECRET_IN_ERROR}`);
  }

  @Get('conflict')
  conflict(): never {
    throw new ConflictError('CASE_READ_ONLY', 'The case is read-only.');
  }
}

@Module({ controllers: [ProbeController] })
export class ProbeModule {}
