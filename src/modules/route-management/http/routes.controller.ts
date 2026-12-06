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
import { RoutesService } from '../application/routes.service.js';
import type { Route, RouteDefinition } from '../domain/route-management.types.js';
import { ADMIN_API_KEY_ACTOR, AdminApiKeyGuard } from './admin-api-key.guard.js';
import {
  IdParams,
  page,
  type Page,
  RouteBody,
  RouteListQuerySchema,
  RouteResponse,
  toPage,
} from './schemas.js';

function toDefinition(body: RouteBody): RouteDefinition {
  return {
    name: body.name,
    method: body.method,
    path: body.path,
    serviceId: body.serviceId,
    upstreamPath: body.upstreamPath ?? null,
    status: body.status ?? 'active',
    authMode: body.authMode ?? 'jwt',
    requiredScopes: body.requiredScopes ?? [],
    params: body.params,
  };
}

@ApiTags('admin: routes')
@ApiSecurity('admin-api-key')
@ApiUnauthorizedResponse()
@UseGuards(AdminApiKeyGuard)
@Controller('admin/v1/routes')
export class RoutesController {
  constructor(private readonly routes: RoutesService) {}

  @Post()
  @ApiBody({ schema: toOpenApiSchema(RouteBody) })
  @ApiCreatedResponse({ schema: toOpenApiSchema(RouteResponse) })
  create(@Body(new TypeBoxValidationPipe(RouteBody)) body: RouteBody): Promise<Route> {
    return this.routes.create(toDefinition(body), ADMIN_API_KEY_ACTOR);
  }

  @Get()
  @ApiOkResponse({ schema: toOpenApiSchema(page(RouteResponse)) })
  async list(
    @Query(new TypeBoxValidationPipe(RouteListQuerySchema, { coerce: true }))
    query: RouteListQuerySchema,
  ): Promise<Page<Route>> {
    const items = await this.routes.list({
      limit: query.limit,
      ...(query.serviceId ? { serviceId: query.serviceId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.method ? { method: query.method } : {}),
      ...(query.after ? { afterId: query.after } : {}),
    });
    return toPage(items, query.limit);
  }

  @Get(':id')
  @ApiOkResponse({ schema: toOpenApiSchema(RouteResponse) })
  get(@Param(new TypeBoxValidationPipe(IdParams)) params: { id: string }): Promise<Route> {
    return this.routes.get(params.id);
  }

  /** Full replacement, including the parameter set. */
  @Put(':id')
  @ApiBody({ schema: toOpenApiSchema(RouteBody) })
  @ApiOkResponse({ schema: toOpenApiSchema(RouteResponse) })
  replace(
    @Param(new TypeBoxValidationPipe(IdParams)) params: { id: string },
    @Body(new TypeBoxValidationPipe(RouteBody)) body: RouteBody,
  ): Promise<Route> {
    return this.routes.replace(params.id, toDefinition(body), ADMIN_API_KEY_ACTOR);
  }
}
