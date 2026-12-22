---
libs:
  "bullmq":
    version: "^6.9.0"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-21T16:04:00-0300"
  "@nestjs/bullmq":
    version: "^12.0.2"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-21T16:04:00-0300"
  "ioredis":
    version: "^6.2.0"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-21T16:04:00-0300"
  "@aws-sdk/client-s3":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-21T16:04:00-0300"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-21T16:04:00-0300"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-21T16:06:00-0300"
---

# Library references — Phase 03 (Upload e Processamento de Vídeos)

Distilled from Context7 (HTTP API, same index as the `context7` MCP server) for the surfaces the Phase 03 TDs use. Versions checked against the npm registry on 2026-12-21 and against the installed stack (`@nestjs/common`/`@nestjs/core` 11.1.16).

### bullmq

_Used by: phase-03-videos/TD-01, TD-08._

- **v6 breaking change:** `ioredis` is no longer a direct dependency — it is an *optional peer* (`>=5.0.0`) alongside `pg` and `redis`. Redis users must install `ioredis` explicitly.
- **Retries:** `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Without `attempts` a failing job is not retried; without `backoff` retries are immediate.
- **Idempotency:** `jobId` overrides the generated id; "If you attempt to add a job with an id that already exists, it will not be added." → use `jobId = videoId`.
- **Attempt accounting:** `job.attemptsMade` is incremented **after** `moveToFailed`/`moveToCompleted`, so inside the processor the current attempt is not yet counted. The final attempt is `job.attemptsMade + 1 >= (job.opts.attempts ?? 1)`.
- **Stop retrying:** throwing `UnrecoverableError` moves the job straight to `failed`, overriding `attempts`.
- **Housekeeping:** `removeOnComplete` / `removeOnFail` (boolean | count | `{ age, count }`) — eviction is best-effort when another job finishes.
- `Queue.resume()` is async in v6 (must be awaited).

### @nestjs/bullmq

_Used by: phase-03-videos/TD-01, TD-04._ Peer range of 12.0.2: `@nestjs/common`/`@nestjs/core` `^10 || ^11 || ^12`, `bullmq ^3 … ^6` — compatible with the installed Nest 11.

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: { host: configService.get('QUEUE_HOST'), port: configService.get('QUEUE_PORT') },
  }),
  inject: [ConfigService],
});
BullModule.registerQueue({ name: 'audio' });          // name = injection token
constructor(@InjectQueue('audio') private audioQueue: Queue) {}   // producer

@Processor('audio')
export class AudioConsumer extends WorkerHost {        // consumer
  async process(job: Job<...>) { ... }
  @OnWorkerEvent('active') onActive(job: Job) { ... }
}
```

- Worker process without HTTP: `NestFactory.createApplicationContext(WorkerModule)` + `app.enableShutdownHooks()` so SIGTERM runs `onModuleDestroy`/`onApplicationShutdown` (closes the BullMQ worker and DB connections).
- Test helper: `getQueueToken(name)` returns the queue provider token (`module.get<Queue>(getQueueToken('video-processing'))`).

### ioredis

_Used by: phase-03-videos/TD-01 (BullMQ connection driver)._

- **v6 breaking changes:** requires Node.js 20+ (project image is Node 25) and uses **RESP3 by default** (`protocol: 2` restores v5 wire protocol). Constructor options unchanged.
- `maxRetriesPerRequest` default `20`; `null` disables the limit (BullMQ workers require blocking commands not to be cut — pass `maxRetriesPerRequest: null` for worker connections).

### @aws-sdk/client-s3

_Used by: phase-03-videos/TD-02, TD-03, TD-05._

- S3-compatible endpoint: `new S3Client({ endpoint: 'http://minio:9000', forcePathStyle: true, region, credentials: { accessKeyId, secretAccessKey } })` — `forcePathStyle` (v2 `s3ForcePathStyle`) puts the bucket in the path, required for MinIO.
- Multipart: `CreateMultipartUploadCommand` → `UploadId`; `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })`; `CompleteMultipartUploadCommand({ ..., MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`; `AbortMultipartUploadCommand`.
- Single `PutObject` is limited to **5 GB** (`EntityTooLarge`); objects above that require multipart (up to 5 TB).
- `HeadObjectCommand` (size check after completion), `PutObjectCommand` (thumbnail), `GetObjectCommand` with `ResponseContentDisposition` / `ResponseContentType` overrides (download as attachment).

### @aws-sdk/s3-request-presigner

_Used by: phase-03-videos/TD-02, TD-05, TD-07._

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const url = await getSignedUrl(client, new UploadPartCommand({...}), { expiresIn: 3600 });
```

- `expiresIn` defaults to **900 s** when omitted; options (`expiresIn`, `signingDate`) are forwarded to the SigV4 presigner.
- SigV4 signs the `host` — the URL is only valid for the exact endpoint configured on the client used to presign (hence a dedicated client built with `S3_PUBLIC_ENDPOINT` for URLs handed to clients, per TD-03).
