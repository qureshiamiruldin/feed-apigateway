import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { toOpenApiSchema } from '../../../common/openapi/to-openapi-schema.js';
import { TypeBoxValidationPipe } from '../../../common/validation/typebox-validation.pipe.js';
import { ServiceRegistryService } from '../application/service-registry.service.js';
import type { RegisteredService } from '../domain/route-management.types.js';
import { ADMIN_API_KEY_ACTOR, AdminApiKeyGuard } from './admin-api-key.guard.js';
import {
  IdParams,
  page,
  type Page,
  ServiceBody,
  ServiceListQuerySchema,
  ServiceResponse,
  toPage,
} from './schemas.js';

@ApiTags('admin: services')
@ApiSecurity('admin-api-key')
@ApiUnauthorizedResponse()
@UseGuards(AdminApiKeyGuard)
@Controller('admin/v1/services')
export class ServicesController {
  constructor(private readonly registry: ServiceRegistryService) {}

  @Post()
  @ApiBody({ schema: toOpenApiSchema(ServiceBody) })
  @ApiCreatedResponse({ schema: toOpenApiSchema(ServiceResponse) })
  create(
    @Body(new TypeBoxValidationPipe(ServiceBody)) body: ServiceBody,
  ): Promise<RegisteredService> {
    return this.registry.create({ ...body, status: body.status ?? 'active' }, ADMIN_API_KEY_ACTOR);
  }

  @Get()
  @ApiOkResponse({ schema: toOpenApiSchema(page(ServiceResponse)) })
  async list(
    @Query(new TypeBoxValidationPipe(ServiceListQuerySchema, { coerce: true }))
    query: ServiceListQuerySchema,
  ): Promise<Page<RegisteredService>> {
    const items = await this.registry.list({
      limit: query.limit,
      ...(query.status ? { status: query.status } : {}),
      ...(query.after ? { afterId: query.after } : {}),
    });
    return toPage(items, query.limit);
  }

  @Get(':id')
  @ApiOkResponse({ schema: toOpenApiSchema(ServiceResponse) })
  get(
    @Param(new TypeBoxValidationPipe(IdParams)) params: { id: string },
  ): Promise<RegisteredService> {
    return this.registry.get(params.id);
  }

  @Put(':id')
  @ApiBody({ schema: toOpenApiSchema(ServiceBody) })
  @ApiOkResponse({ schema: toOpenApiSchema(ServiceResponse) })
  replace(
    @Param(new TypeBoxValidationPipe(IdParams)) params: { id: string },
    @Body(new TypeBoxValidationPipe(ServiceBody)) body: ServiceBody,
  ): Promise<RegisteredService> {
    return this.registry.replace(
      params.id,
      { ...body, status: body.status ?? 'active' },
      ADMIN_API_KEY_ACTOR,
    );
  }
}
