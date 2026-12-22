import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import type { ProcessVideoJobData } from '../videos/video-processing.constants';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  let service: { process: jest.Mock };

  const job = (attemptsMade: number, attempts?: number) =>
    ({
      id: 'video-id',
      data: { videoId: 'video-id' },
      attemptsMade,
      opts: attempts === undefined ? {} : { attempts },
    }) as unknown as Job<ProcessVideoJobData>;

  beforeEach(async () => {
    service = { process: jest.fn().mockResolvedValue(undefined) };
    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: VideoProcessingService, useValue: service },
      ],
    }).compile();
    processor = module.get(VideoProcessingProcessor);
  });

  it.each([
    [0, 3, false],
    [1, 3, false],
    [2, 3, true],
    [0, undefined, true],
  ])(
    'with attemptsMade=%i and attempts=%p passes isFinalAttempt=%p',
    async (attemptsMade, attempts, expected) => {
      await processor.process(job(attemptsMade, attempts));

      expect(service.process).toHaveBeenCalledWith('video-id', expected);
    },
  );

  it('should rethrow processing errors so BullMQ can retry', async () => {
    service.process.mockRejectedValueOnce(new Error('network down'));

    await expect(processor.process(job(0, 3))).rejects.toThrow('network down');
  });
});
