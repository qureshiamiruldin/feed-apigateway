import { Controller, Get, HttpCode, HttpStatus, Res } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import Type from 'typebox';
import { toOpenApiSchema } from '../../common/openapi/to-openapi-schema.js';
import { ReadinessService, type ReadinessResult } from './readiness.service.js';

const LivenessSchema = Type.Object({ status: Type.Literal('ok') });

const ReadinessSchema = Type.Object({
  status: Type.Union([
    Type.Literal('ready'),
    Type.Literal('not_ready'),
    Type.Literal('shutting_down'),
  ]),
  checks: Type.Record(Type.String(), Type.Union([Type.Literal('up'), Type.Literal('down')])),
});

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly readiness: ReadinessService) {}

  /** Process liveness. Never checks dependencies, so a DB outage cannot trigger restarts. */
  @Get('live')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ schema: toOpenApiSchema(LivenessSchema) })
  liveness(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Dependency readiness. 503 removes the instance from load-balancer rotation. */
  @Get('ready')
  @ApiOkResponse({ schema: toOpenApiSchema(ReadinessSchema) })
  @ApiServiceUnavailableResponse({ schema: toOpenApiSchema(ReadinessSchema) })
  async readinessProbe(
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Omit<ReadinessResult, 'ready'>> {
    const { ready, ...body } = await this.readiness.evaluate();
    void reply.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return body;
  }
}
