import { getSharedConfigToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { queueTestOptions } from '../test/queue-test-config';
import { VideoProcessingProcessor } from './video-processing.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the processor, processing service, storage and repositories', async () => {
    const module = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(getSharedConfigToken())
      .useValue(queueTestOptions())
      .compile();

    expect(module.get(VideoProcessingProcessor)).toBeInstanceOf(
      VideoProcessingProcessor,
    );
    await module.close();
  }, 30000);
});
