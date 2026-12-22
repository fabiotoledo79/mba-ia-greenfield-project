# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Infra: dependências, Redis, MinIO e FFmpeg no ambiente
- **Status:** completed
- **Tests:** no tests
- **Observations:** 
  - Installed `ioredis@^5.11.1` instead of the 6.x candidate listed in the decisions doc: `typeorm@0.3.28` declares the optional peer `ioredis@^5.0.4` (ERESOLVE with 6.x), and BullMQ 6 accepts `ioredis >=5.0.0`; TD-01 names `ioredis` without pinning a version.
  - The `minio` healthcheck uses bash `/dev/tcp` + `read` because the Chainguard image ships neither curl nor grep.
  - Verified: all services healthy; `ffprobe`/`ffmpeg` 5.1.9 in `nestjs-api`; Redis `appendonly yes`.

### SI-03.2 — Namespaces de configuração de storage e fila
- **Status:** completed
- **Tests:** 8 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:** 
  - `compose.yaml` passes `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` to `minio` by interpolating `S3_ACCESS_KEY`/`S3_SECRET_KEY` from `.env`.
  - Out of scope (pre-existing): `.env.example` still carries the unquoted `MAIL_FROM="StreamTube" <noreply@streamtube.com>`, which breaks `docker compose` parsing when the file is copied to `.env` (see `nestjs-project/CLAUDE.md` → Environment File Conventions). Suggested follow-up: quote that value.

### SI-03.3 — Módulo de storage (S3/MinIO)
- **Status:** completed
- **Tests:** 7 passing (`storage.module.spec.ts` 1, `storage.service.integration-spec.ts` 6 against the real MinIO)
- **Observations:** 
  - Added `src/test/storage-test-config.ts` (test helper): integration tests sign presigned URLs with the internal endpoint, since `localhost:9000` is unreachable from inside the `nestjs-api` container.
  - Out of scope: `.claude/skills/testing-guide-nestjs-project/SKILL.md` still says "local storage uploads" / "or local adapter" (§2 and §3) — only `references/external-systems.md` was in scope for validation IC-1. Suggested follow-up: align those two lines with the MinIO strategy.

### SI-03.4 — Entidade Video e migration CreateVideos
- **Status:** completed
- **Tests:** 11 passing in SI files (`video.entity.integration-spec.ts` 6, `migrations.integration-spec.ts` 3) + 2 existing; full unit/integration suite 162/162 (run twice, repeatable)
- **Observations:** 
  - Added the inverse side `Channel.videos` (`@OneToMany`) per `.claude/rules/nestjs-entities.md` ("always define both sides"). Consequence: every test DataSource listing `Channel` must also list `Video`; added `Video` to the `ALL_ENTITIES` arrays of 10 existing specs (auth, users, channels).
  - Created a minimal `VideosModule` (`TypeOrmModule.forFeature([Video])`) registered in `AppModule` here instead of in SI-03.6: with `autoLoadEntities`, booting `AppModule` failed with "Entity metadata for Channel#videos was not found" until `Video` was registered by its owning module.
  - `migrations.integration-spec.ts`: the reset now also drops enum types (fixes the pre-existing "type verification_tokens_type_enum already exists" failure) and drops tables sequentially (the parallel `Promise.all` deadlocked once `videos` joined the FK chain).
  - Migration generated via CLI (`npm run migration:generate`) and formatted with Prettier; content unchanged.

### SI-03.5 — Geração de slug e exceções de domínio de vídeos
- **Status:** completed
- **Tests:** 16 passing (`slug.util.spec.ts` 3, `domain-exception.filter.spec.ts` 13 incl. 7 new)
- **Observations:** none

### SI-03.6 — Pré-cadastro do vídeo como rascunho (POST /videos)
- **Status:** completed
- **Tests:** 26 passing (`videos.module.spec.ts` 1, `videos.service.integration-spec.ts` 3, `channels.service.integration-spec.ts` +2 new (8 total), `test/videos.e2e-spec.ts` 6)
- **Observations:** 
  - Order inside `createDraft`: the multipart upload is opened first and the row is inserted once with `upload_id` set; if the insert fails, the multipart upload is aborted. Same outcome as the plan's "persist draft, then create multipart and store upload_id", without ever leaving a draft that lacks `upload_id`.
  - Added `src/common/database/pg-errors.ts` (`isUniqueViolationOn`) for the slug retry. Out of scope: `ChannelsService` keeps its private copy of the same check; suggested follow-up: reuse the shared helper there.
  - Added test fixtures `src/test/videos-test-fixtures.ts` (channel owner / user without channel). E2E tokens are signed with the app's `JwtService`, the same signer the guard verifies.

### SI-03.7 — Assinatura sob demanda das URLs de partes (POST /videos/:id/upload-parts)
- **Status:** completed
- **Tests:** 20 passing (`videos.service.integration-spec.ts` 8, `test/videos.e2e-spec.ts` 12)
- **Observations:** 
  - `VideosService` injects `storageConfig` to report `expiresIn` (`UPLOAD_PART_URL_EXPIRATION_SECONDS`).

### SI-03.8 — Conclusão do upload e enfileiramento do processamento (POST /videos/:id/upload-completion)
- **Status:** completed
- **Tests:** 33 passing in SI files (`videos.service.integration-spec.ts` 13, `videos.service.spec.ts` 2, `videos.module.spec.ts` 1, `test/videos.e2e-spec.ts` 18 incl. 6 new); real MinIO + Redis
- **Observations:** 
  - Replaced `@nestjs/bullmq@12.0.2` (the version in the decisions doc/library-refs) with `@nestjs/bullmq@^11.0.5`: 12.x is published as ESM-only (`\"type\": \"module\"`), and Jest in this CommonJS project fails to parse it (`SyntaxError: Unexpected token 'export'`). 11.0.5 supports Nest 11 and `bullmq ^6`, with the same API (`BullModule`, `@InjectQueue`, `@Processor`, `WorkerHost`, `getQueueToken`).
  - Created `src/config/bullmq-options.factory.ts` here (the plan lists it in SI-03.10) because `AppModule` needs it for `BullModule.forRootAsync`. Producer options keep ioredis defaults (fail fast); worker options set `maxRetriesPerRequest: null`.
  - Retrying a completion after an enqueue failure: the status goes back to `draft` with the original `upload_id`. On retry the storage answers `NoSuchUpload` (the upload was already assembled); `completeUpload` accepts that when the object exists, then re-checks the size. Covered by an integration test.
  - Storage errors are mapped inside `src/storage` (`MultipartUploadRejectedError`, `findObjectSize`), so `VideosService` doesn't depend on AWS SDK error types.
  - Tests use the BullMQ key prefix `bull-test` (`src/test/queue-test-config.ts`; e2e overrides `getSharedConfigToken()`), so the `video-worker` container (default prefix `bull`) never picks up test jobs.

### SI-03.9 — Extração de metadados e thumbnail com FFmpeg
- **Status:** completed
- **Tests:** 4 passing (`ffmpeg.service.integration-spec.ts`: real ffprobe/ffmpeg reading the fixture from MinIO through a presigned URL)
- **Observations:** 
  - Fixture `test/fixtures/sample.mp4` (29.9 KB, 2 s, 1920x1080 H.264 + AAC, generated with `ffmpeg -f lavfi testsrc + sine`): the 1080p size lets the test check the 1280px thumbnail cap.
  - The thumbnail is written to stdout with `-f image2pipe -c:v mjpeg pipe:1` (the plan's `-f image2` pointed at `pipe:1`; same JPEG output).
  - `NotAVideoError` is raised when ffprobe reports "Invalid data found when processing input" or when there is no video stream; other ffprobe/ffmpeg failures (e.g. network) propagate so BullMQ can retry them.

### SI-03.10 — Video worker: consumo da fila e transição para ready/failed
- **Status:** completed
- **Tests:** 16 passing (`worker.module.spec.ts` 1, `video-processing.processor.spec.ts` 5, `video-processing.service.integration-spec.ts` 5, `video-processing.processor.integration-spec.ts` 1 + earlier ffmpeg 4); full unit/integration suite 206/206
- **Observations:** 
  - Live check against the Compose stack: a `process-video` job on the default prefix for a seeded `processing` video was consumed by the `video-worker` container, and the video reached `ready` (duration 2 s, `videos/{id}/thumbnail.jpg` 21.7 KB in MinIO). Test rows/objects were removed afterwards.
  - `WorkerModule` imports `UsersModule` (which brings `ChannelsModule`) so the `User`/`Channel` metadata that `Video` relates to is registered by the owning modules; without it TypeORM fails to build the `Video#channel` relation.
  - Added test fixture `src/test/video-processing-fixtures.ts`. A "transient" failure is simulated with a `processing` video whose original object is missing (ffprobe gets a 404, which is retryable).
  - Processor failures are logged and rethrown so BullMQ applies retries/backoff (catch-log-rethrow, per `.claude/rules/nestjs-services.md` background-task guidance).

### SI-03.11 — Streaming e download (GET /videos/:slug/stream e /download)
- **Status:** completed
- **Tests:** 11 new passing (`videos.service.integration-spec.ts` +5 → 18, `test/videos.e2e-spec.ts` +6 → 24); full suites: unit/integration 211/211, e2e 76/76
- **Observations:** 
  - `Content-Disposition` for downloads is `attachment; filename="<ascii fallback>"; filename*=UTF-8''<encoded>` so non-ASCII file names still download with their name; the ASCII part matches the plan's `attachment; filename="{fileName}"`.
  - The endpoints use `@Redirect()` with a dynamic `{ url, statusCode: 302 }` return, which keeps the controller free of `@Res()`.
  - Added `deleteStoredVideoObjects` (`src/test/video-processing-fixtures.ts`): video specs now delete each video's original/thumbnail from MinIO before wiping tables, so test runs don't pile objects up in the dev bucket.

### SI-03.12 — Contrato OpenAPI e documentação do módulo de vídeos
- **Status:** completed
- **Tests:** 11 passing (`openapi-export.integration-spec.ts`, 2 new: the five `videos` operations with tag/summary; stream/download public with `302`, `POST /videos` protected)
- **Observations:** 
  - Regenerated `nestjs-project/openapi.json` (+5 `/videos` paths, `CreateVideoDto`/`SignUploadPartsDto`/`CompleteUploadDto` schemas).
  - Out of scope (pre-existing): `npm run openapi:export` runs through ts-node, where the `@nestjs/swagger` CLI plugin's AST transformer doesn't run (`src/metadata.ts` is a stub), so request DTO schemas are exported with empty `properties`. This already applied to every auth DTO in the committed `openapi.json` before this phase. Suggested follow-up: generate plugin metadata (`PluginMetadataGenerator`) or export from the `nest build` output.
  - Updated the root `CLAUDE.md` (Message Queue = Redis + BullMQ; new "Videos (Phase 03)" section) and `nestjs-project/CLAUDE.md` (services `video-worker`/`redis`/`minio`, readiness checks, `start:worker`, FFmpeg in the image, test isolation for MinIO/Redis).

## Final verification

Run on `feature/phase-03-videos` after merging `dev` (which now includes `bugfix/lint-baseline`), against a freshly migrated database and the running Compose stack (`db`, `redis`, `minio`, `mailpit`, `video-worker`):

- `npx tsc --noEmit` → exit 0
- `npm run lint` → exit 0 (0 errors, 23 pre-existing warnings from rules configured as `warn`)
- `npm test -- --runInBand` → 35 suites, 213/213 passing
- `npm run test:e2e` → 4 suites, 76/76 passing

**Observations:**
- `npm run lint` already failed on `dev` with 150 errors before this phase. Per the scope rules they were fixed on a separate branch, `bugfix/lint-baseline`, merged into `dev` and then into this branch. Phase 03 code was made lint-clean in its own commits.
- `dev`'s `migrations.integration-spec.ts` fails whenever the database is already migrated: it drops the tables but not the `verification_tokens_type_enum` type. This branch's version of the spec drops the tables one after another and then the enum types (SI-03.4), so the bug goes away when this branch merges into `dev`.
- Out-of-scope follow-ups recorded above: unquoted `MAIL_FROM` in `.env.example`, the testing-guide SKILL.md still mentions a "local adapter" for storage, `ChannelsService` could reuse `src/common/database/pg-errors.ts`, and the OpenAPI export has empty request-DTO schemas.
