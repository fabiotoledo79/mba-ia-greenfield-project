import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './video-processing/worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // SIGTERM/SIGINT close the BullMQ worker and the DB pool gracefully.
  app.enableShutdownHooks();
  Logger.log('Video worker started', 'Worker');
}
void bootstrap();
