// The two Public endpoints of the API (API_DESIGN §1.2, §2): the only
// handlers marked with the Public decorator. Every other route needs a valid access token.
import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../common/http/public.decorator';
import { HealthService } from './health.service';

class HealthStatusDto {
  @ApiProperty({ enum: ['ok', 'unavailable'] })
  status!: 'ok' | 'unavailable';
}

@ApiTags('health')
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Public()
  @Get('live')
  @HttpCode(200)
  @ApiOperation({ summary: 'Liveness: the process is running' })
  @ApiOkResponse({ type: HealthStatusDto })
  live(): HealthStatusDto {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @ApiOperation({ summary: 'Readiness: database, object store, identity provider keys and (if required) the malware scanner are reachable' })
  @ApiOkResponse({ type: HealthStatusDto })
  @ApiServiceUnavailableResponse({ type: HealthStatusDto })
  async ready(@Res({ passthrough: true }) res: Response): Promise<HealthStatusDto> {
    const report = await this.health.readiness();
    res.status(report.ok ? 200 : 503);
    return { status: report.ok ? 'ok' : 'unavailable' };
  }
}
