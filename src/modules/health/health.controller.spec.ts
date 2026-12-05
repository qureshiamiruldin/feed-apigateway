import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller.js';
import { ReadinessService } from './readiness.service.js';

describe('HealthController (unit)', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [ReadinessService],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  it('reports the process as alive', () => {
    expect(controller.liveness()).toEqual({ status: 'ok' });
  });
});
