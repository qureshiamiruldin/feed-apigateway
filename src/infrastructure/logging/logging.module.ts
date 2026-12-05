import { type DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { AppConfig } from '../../config/configuration.js';
import { buildPinoHttpOptions } from './logger.options.js';

@Module({})
export class LoggingModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: LoggingModule,
      imports: [LoggerModule.forRoot({ pinoHttp: buildPinoHttpOptions(config) })],
      exports: [LoggerModule],
    };
  }
}
