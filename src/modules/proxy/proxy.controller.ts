import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ProxyService } from './proxy.service.js';

/**
 * Catch-all for registry-defined routes. Gateway-owned static routes
 * (/health, /admin, /docs) are more specific and always win.
 */
@ApiExcludeController()
@Controller()
export class ProxyController {
  constructor(private readonly proxy: ProxyService) {}

  // Fastify (find-my-way) wildcard; path-to-regexp's '{*path}' is rejected by Fastify.
  @All('*')
  handle(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    return this.proxy.handle(req, reply);
  }
}
