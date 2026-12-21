---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-21
scope_description: "Backend foundation for video upload and processing: queue technology, direct-to-storage upload of up to 10GB, object-storage client and key layout, video worker runtime, FFmpeg-based metadata/thumbnail extraction, unique video URL, streaming/download delivery, and the video status lifecycle with failure handling."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the video module (draft pre-registration, upload handshake, upload completion, streaming/download endpoints), the new infrastructure in `compose.yaml` (object storage, queue, video worker) and the worker process that consumes processing jobs.
- `next-frontend/` — no open decision in this document: the video interface is out of scope for this phase (upload screen, player and download button belong to Phases 04/05). The upload handshake (TD-02) and streaming/download delivery (TD-07) are client-facing contracts that the frontend will consume later without reopening them.

_Inherited constraints (not reopened):_ PostgreSQL 17 + TypeORM data-mapper with versioned migrations (Phase 01); global JWT guard with `@Public()` opt-out, custom domain exception filter and `class-validator` DTOs (Phase 02 `phase-02-auth/TD-02`, `TD-06`, `TD-07`); every user owns exactly one channel (Phase 02); object storage is S3-compatible — MinIO locally, S3 in production (`docs/diagrams/software-arch.mermaid`, `CLAUDE.md`).

_Versions checked (nestjs-project/package.json + npm registry, 2026-12-21):_ `@nestjs/common`/`@nestjs/core` 11.1.16, `typeorm` 0.3.28, `pg` 8.20; candidates `bullmq` 6.9.0, `@nestjs/bullmq` 12.0.2 (peer `@nestjs/common ^10 || ^11 || ^12`, `bullmq ^3…^6`), `ioredis` 6.2.0, `pg-boss` 12.43.0, `@aws-sdk/client-s3` / `@aws-sdk/s3-request-presigner` 3.1194.0, `fluent-ffmpeg` 2.1.3 (flagged "no longer supported" on npm). Documentation consulted via Context7 (`/taskforcesh/bullmq`, `/nestjs/docs.nestjs.com`, `/aws/aws-sdk-js-v3`).

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The C4 diagram leaves the "Message Queue" container as `TBD`. The API must publish a processing job after each upload and a separate video worker must consume it with retries. This is the main stack decision of the phase: it adds (or not) a new container to `compose.yaml`, new env keys, and the producer/consumer libraries used by both API and worker.

**Options:**

### Option A: BullMQ on Redis (`bullmq` + `@nestjs/bullmq` + `ioredis`)
- Jobs live in a dedicated Redis container; the API injects a `Queue` (`@InjectQueue`) and the worker extends `WorkerHost` (`@Processor`). Official NestJS integration (`docs.nestjs.com/techniques/queues`).
- **Pros:** Battle-tested default backend of BullMQ ("the most battle-tested option" per BullMQ docs); built-in attempts/backoff, job ids for idempotency, events (`failed`, `completed`); first-class NestJS module (`BullModule.forRootAsync`, `registerQueue`); queue load isolated from the transactional database; maps 1:1 to the "Message Queue" container in the C4 diagram.
- **Cons:** New infrastructure (Redis container + `REDIS_HOST`/`REDIS_PORT` env keys); in BullMQ v6 `ioredis` is an optional peer and must be installed explicitly; Redis persistence must be configured (AOF) to avoid losing queued jobs on restart.

### Option B: BullMQ on PostgreSQL (BullMQ v6 Postgres backend)
- Same BullMQ API, but the job store is the existing PostgreSQL instance (`pg` already installed); BullMQ's schema is created by `runMigrations(client)`.
- **Pros:** No new container; jobs can be enqueued in the same database the API already uses; same NestJS integration surface.
- **Cons:** New in v6 — BullMQ docs state some operations are "not implemented yet" on the Postgres backend and processing throughput is ~1.5–2× lower than Redis; mixes queue churn with transactional tables; `@nestjs/bullmq` docs and examples are Redis-centric.

### Option C: pg-boss (PostgreSQL-based queue)
- Mature Postgres-only job queue using `SKIP LOCKED`; no official NestJS module (wrapped manually in a provider).
- **Pros:** No new container; transactional enqueue in the same DB; mature library.
- **Cons:** No official NestJS integration (custom lifecycle/DI wrapper); polling-based delivery; same coupling of queue load with the main database; less NestJS community material.

### Option D: RabbitMQ (`amqplib` / `@golevelup/nestjs-rabbitmq`)
- Dedicated AMQP broker container; API publishes to an exchange, worker consumes a queue.
- **Pros:** Full message broker (routing, DLX), language-agnostic consumers, strong delivery guarantees.
- **Cons:** Heavier operational footprint for a single job type; retries with backoff require DLX/TTL plumbing by hand; no job-state introspection (attempts, failure reason) out of the box.

**Recommendation:** **Option A (BullMQ on Redis)** — it is the queue NestJS documents officially, gives retries/backoff/job-id idempotency without custom plumbing, and keeps heavy job churn out of the PostgreSQL instance that already holds users/channels/videos; the cost is one Redis container (with AOF on), which is exactly the "Message Queue" container the architecture already reserves. Option B is attractive to avoid Redis but its backend is still incomplete in v6.

**Decision:** A (BullMQ on Redis)
**Libraries:** bullmq, @nestjs/bullmq, ioredis

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Backend

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** A 10GB file cannot traverse the API without holding a Node process (memory, sockets, timeouts) for the whole transfer. A single presigned `PutObject` is capped at 5GB by S3, so a 10GB object requires the S3 multipart protocol or a resumable protocol. The project plan also lists, as a point of attention, that the upload must allow resuming after a connection failure. The upload start is the moment the draft video must be pre-registered. Client-facing contract (consumed by the frontend in a later phase).

**Options:**

### Option A: Direct-to-storage S3 multipart upload with presigned part URLs
- `POST /videos` pre-registers the draft and calls `CreateMultipartUpload`; the client requests presigned `UploadPart` URLs, PUTs each part straight to the storage, then calls the API to `CompleteMultipartUpload` with the parts' ETags.
- **Pros:** Zero video bytes go through the API (constant memory/CPU regardless of size); parts can be retried/resumed individually; works identically on MinIO and S3; supports objects up to 5TB (10,000 parts).
- **Cons:** Three-step handshake (start → sign parts → complete); the storage must be reachable by the client (public endpoint + CORS exposing `ETag` when a browser client arrives); abandoned uploads leave incomplete multiparts that need a lifecycle rule/abort.

### Option B: tus resumable protocol terminated in the API (`@tus/server` + S3 store)
- The API hosts a tus endpoint; the client sends chunks with `PATCH` requests and the server relays them to S3 via the tus S3 store.
- **Pros:** Standard resumable protocol with mature clients (`tus-js-client`, Uppy); resume semantics built in.
- **Cons:** Every byte of the 10GB flows through the API process (bandwidth and event-loop pressure on the same process that serves REST); extra dependency and protocol surface inside NestJS/Express; scaling uploads means scaling the API.

### Option C: Streaming `multipart/form-data` through the API to S3 (`busboy` + `@aws-sdk/lib-storage`)
- The client posts the file to the API; the API pipes the stream into an S3 managed multipart upload.
- **Pros:** Simplest client contract (one request).
- **Cons:** Holds an API connection for the whole transfer; no resume (a dropped connection restarts 10GB); same throughput coupling as Option B — exactly the "travar o sistema" scenario the phase must avoid.

**Recommendation:** **Option A (presigned S3 multipart)** — it is the only option where the API never carries video bytes, it resumes per part, and it uses the storage's native protocol on both MinIO and S3. Parameters to fix with it: maximum file size `10 GiB` (10,737,418,240 bytes) validated at pre-registration; fixed part size `100 MiB` (≤ 103 parts for 10 GiB, well inside the 10,000-part / 5 MiB-minimum S3 limits); presigned part URLs signed on demand with a 1-hour expiry so a resumed upload asks for fresh URLs.

**Decision:** A (Presigned S3 multipart, direct to storage)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-03: Object Storage Client, Key Layout and Endpoints

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage product is fixed (S3-compatible; MinIO locally). What must be decided is the client library used by API and worker, how videos and thumbnails are organized, and how presigned URLs stay valid for a client outside the Docker network while containers talk to the service by its Compose name (`CLAUDE.md` Docker Networking rule). These choices are cross-component: env schema, `compose.yaml`, API and worker.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`), single private bucket with per-video prefixes, internal + public endpoints
- One private bucket (`S3_BUCKET`), keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. Server-side calls use `S3_ENDPOINT` (`http://minio:9000`); presigning uses a second client configured with `S3_PUBLIC_ENDPOINT` (host-reachable), both with `forcePathStyle: true`.
- **Pros:** Same SDK works unchanged against AWS S3 in production (endpoint swap only); official presigner for multipart parts; per-video prefix keeps all artifacts of a video together (single prefix delete); private bucket — every access is signed.
- **Cons:** Two client instances (internal/public) to keep consistent; SigV4 signs the host, so the public endpoint must be the exact host the client uses.

### Option B: MinIO JavaScript client (`minio`), two buckets (`videos`, `thumbnails`)
- MinIO's own SDK with `presignedUrl`; one bucket per artifact type.
- **Pros:** Lighter SDK; simple bucket-level policies per type.
- **Cons:** Ties code to a vendor SDK while production targets AWS S3; the AWS SDK is the canonical client documented for S3 multipart presigning; two buckets double the policy/CORS setup.

### Option C: AWS SDK v3 with a public-read bucket for thumbnails
- Same as Option A for videos, but thumbnails in a public-read bucket served by plain URLs.
- **Pros:** Thumbnail URLs are cacheable and never expire.
- **Cons:** Introduces bucket policies and a second bucket for a gain only realized when listing pages exist (Phases 04/07); unsigned public access is a different security posture to maintain.

**Recommendation:** **Option A** — the AWS SDK is the only client that is correct for both MinIO (dev) and S3 (prod) without code changes, a single private bucket with `videos/{videoId}/…` prefixes keeps storage growth and cleanup per video simple, and the internal/public endpoint split is the minimal way to honor the Compose-service-name rule while giving clients signed URLs they can reach.

**Decision:** A (AWS SDK v3, single private bucket, internal + public endpoints)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

---

## TD-04: Video Worker Runtime

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The C4 diagram defines a separate "Video Worker (FFmpeg)" container that consumes the queue and updates DB and storage. The worker needs FFmpeg binaries (the API image does not), the `Video` entity, storage access and config validation. Where its code lives and how it boots affects `compose.yaml`, Dockerfiles and module boundaries.

**Options:**

### Option A: Same NestJS codebase, separate entrypoint and container
- `src/worker.ts` boots `NestFactory.createApplicationContext(WorkerModule)` (no HTTP listener); a `video-worker` Compose service runs it from an image that adds FFmpeg.
- **Pros:** Reuses entities, config validation, storage service and TypeORM setup with no duplication; independent scaling and failure isolation from the API; matches the C4 container split; official NestJS pattern (application context for workers).
- **Cons:** The worker image carries the whole project's dependencies; module graph must keep HTTP-only pieces (controllers, guards) out of `WorkerModule`.

### Option B: Processor inside the API process
- The `@Processor` class is registered in `AppModule`; the API process also consumes jobs.
- **Pros:** No extra container or entrypoint; simplest wiring.
- **Cons:** FFmpeg CPU load competes with HTTP requests in the same process ("sem travar o sistema" is violated under load); API image must include FFmpeg; contradicts the C4 container split.

### Option C: Separate subproject (`video-worker/`) with its own package
- Standalone Node project with its own dependencies and DB access.
- **Pros:** Smallest worker image; fully independent lifecycle.
- **Cons:** Duplicates the entity, migrations awareness, config schema and storage client (drift risk); new subproject tooling (lint, tests, tsconfig) to maintain.

**Recommendation:** **Option A** — the worker shares the `Video` entity, config schema and storage service with the API, so a second entrypoint in the same codebase avoids duplicated domain code while still running as its own container with FFmpeg, as the architecture prescribes.

**Decision:** A (Same codebase, separate entrypoint and container)
**Libraries:** —

---

## TD-05: Metadata Extraction and Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must extract duration and technical metadata and produce a thumbnail from a video frame. Inputs can be 10GB, so how the worker reads the object matters as much as which FFmpeg wrapper is used.

**Options:**

### Option A: System `ffprobe`/`ffmpeg` via `child_process.execFile`, reading the object through a presigned internal URL
- `ffprobe -print_format json -show_format -show_streams <url>` for metadata; `ffmpeg -ss <t> -i <url> -frames:v 1` for the thumbnail, uploaded with `PutObject`. FFmpeg issues HTTP range requests, so only the container header and the needed frame are read.
- **Pros:** No wrapper dependency (FFmpeg installed from the OS package in the worker image); no full 10GB download; JSON output parsed into a typed metadata object; `execFile` avoids shell injection.
- **Cons:** Must map process exit codes/stderr to failures manually; relies on the storage URL being reachable from the worker (internal endpoint).

### Option B: `fluent-ffmpeg` wrapper
- Fluent API over the same binaries.
- **Pros:** Convenient builder API and `ffprobe` helper.
- **Cons:** Package flagged "no longer supported" on npm (deprecated) — a new dependency that is already unmaintained.

### Option C: Download the object to local disk, then run FFmpeg on the file
- Worker streams the object to a temp file and processes it locally.
- **Pros:** Local file access is fastest for multi-pass processing (e.g., transcoding).
- **Cons:** Requires up to 10GB of scratch disk per concurrent job and the full transfer time even though only metadata and one frame are needed.

**Recommendation:** **Option A** — only the header and one frame are needed, so reading via range requests avoids moving 10GB, and calling the binaries directly avoids adopting a deprecated wrapper. Parameters: thumbnail taken at 10% of the duration (avoids black intro frames, falls back to `0s` when duration is unknown), JPEG scaled to max width 1280; persisted metadata: `durationSeconds` plus `width`, `height`, `videoCodec`, `audioCodec`, `formatName`, `bitRate`, `sizeBytes`.

**Decision:** A (System ffprobe/ffmpeg via execFile over presigned URL)
**Libraries:** —

---

## TD-06: Unique Video URL Strategy

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a short, unique URL identifier that never collides with another (project plan, "Pontos de Atenção"). It becomes part of every public route (`/videos/{id}/stream`, later the watch page) and must not leak ordering or volume.

**Options:**

### Option A: Random base62 slug (11 chars) from `node:crypto`, unique index + retry on collision
- Generated at pre-registration with `crypto.randomInt` over `[0-9A-Za-z]`; a `UNIQUE` index guarantees no conflict and the service retries on the rare unique violation (same pattern as channel nickname generation in Phase 02).
- **Pros:** Short, URL-safe, non-enumerable (62^11 ≈ 5.2·10^19); no new dependency; DB constraint is the source of truth for uniqueness.
- **Cons:** Needs retry logic on `23505`; slug is a second identifier besides the UUID primary key.

### Option B: UUID primary key in the URL
- Use the existing UUID `id` directly.
- **Pros:** Zero extra column or logic; already unique.
- **Cons:** 36-char URLs — not "short"; exposes the internal identifier.

### Option C: Sqids/Hashids encoding of a sequential id
- Encode a serial column into a short string with `sqids`.
- **Pros:** Deterministic, collision-free by construction, short.
- **Cons:** Reversible encoding leaks creation order/volume; extra dependency and a serial column alongside the UUID.

**Recommendation:** **Option A** — gives the short, non-enumerable identifier the project plan asks for without a dependency, and reuses the unique-constraint + retry pattern already established for channel nicknames.

**Decision:** A (Random base62 11-char slug + unique index + retry)
**Libraries:** —

---

## TD-07: Streaming and Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Playback must start without downloading the whole file (HTTP range requests / `206 Partial Content`), and users must be able to download the original. The C4 diagram shows the frontend streaming directly from object storage. Anonymous users may watch (project overview); visibility rules (public/unlisted, publication) arrive in Phase 04. Client-facing contract.

**Options:**

### Option A: API resolves the slug and redirects (`302`) to a short-lived presigned `GetObject` URL
- `GET /videos/{slug}/stream` → `302` to a presigned URL (storage answers `Range` with `206`); `GET /videos/{slug}/download` → `302` to a presigned URL with `ResponseContentDisposition: attachment`.
- **Pros:** Range/206 handled natively by S3/MinIO; zero video bytes through the API; access control stays in the API (only `ready` videos resolve); stable API URL usable directly as `<video src>`.
- **Cons:** Presigned URL expiry must outlive a playback session; storage public endpoint must be reachable by clients.

### Option B: API proxies bytes, parsing `Range` and piping `GetObject` ranges
- The API implements `206` itself by forwarding the `Range` header to S3 and piping the body.
- **Pros:** Storage never exposed to clients; full control over headers.
- **Cons:** All playback traffic flows through the API — the bottleneck the phase must avoid; re-implements range semantics the storage already provides.

### Option C: HLS adaptive streaming (worker transcodes to segments + playlist)
- Worker produces `.m3u8` + segments per rendition; player streams segments.
- **Pros:** Adaptive bitrate, best playback experience at scale.
- **Cons:** Full transcoding of up to 10GB per video (hours of CPU, storage multiplied per rendition); far beyond the phase capability, which only requires playback without a full download.

**Recommendation:** **Option A** — progressive playback over range requests satisfies "sem necessidade de download completo" with the storage doing the byte serving, as the C4 diagram prescribes, while the API keeps the access decision. Parameters: presigned playback/download URLs valid for 6 hours; both endpoints are public (`@Public()`) and resolve only videos in status `ready` (others answer `404`); visibility gating is added in Phase 04.

**Decision:** A (302 redirect to short-lived presigned GET URL)
**Libraries:** —

**Revisions:**
- 2026-12-21 — Backend contract kept as `302` + `Location`; consumption under the inherited strict-BFF model (`next-frontend-config-base/TD-03`) clarified: the Next.js Route Handler calls the stream/download endpoints with `redirect: 'manual'` and relays the `Location` header to the browser, so video bytes never flow through the BFF or the API. Rationale: resolves ICC-1 (phase-03-videos validation) without changing this phase's backend; the relay is implemented by the frontend phase that adds the player/download button (Phases 04/05).

---

## TD-08: Video Status Lifecycle and Processing Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The video moves through states from pre-registration to playable. What triggers processing, who transitions each state, and what happens when FFmpeg fails decide the DB enum, the queue job options and the API responses. Depends on TD-01 (retry primitives) and TD-02 (upload completion step).

**Options:**

### Option A: `draft → processing → ready | failed`, triggered by the API's upload-completion call, queue retries then terminal `failed`
- `POST /videos` creates `draft`; the completion endpoint completes the multipart upload, sets `processing` and enqueues `{ videoId }` with `jobId = videoId`; the worker sets `ready` (with metadata/thumbnail) or, after the last attempt (3 attempts, exponential backoff), `failed` with a stored `failureReason`.
- **Pros:** Every transition is explicit and owned by one component; retries absorb transient storage/network errors; `jobId = videoId` makes duplicate completions idempotent; failure is visible in the DB.
- **Cons:** DB update and enqueue are two systems (needs ordering care: enqueue only after the DB change is durable, revert on enqueue error).

### Option B: Storage event notification triggers processing (MinIO/S3 bucket notification → queue)
- The storage publishes an `ObjectCreated` event when the multipart completes; a consumer moves the video to `processing`.
- **Pros:** Processing starts even if the client never calls the API after uploading.
- **Cons:** Vendor-specific notification setup (MinIO targets vs S3 → SQS/EventBridge), different in dev and prod; `CompleteMultipartUpload` still needs the client's ETags, so the API call exists anyway.

### Option C: Same states as A, but no automatic retry (fail fast) and a manual reprocess endpoint
- First error marks `failed`; owner can request reprocessing.
- **Pros:** Simple worker logic; user-driven recovery.
- **Cons:** Transient errors (storage hiccup, worker restart) become user-visible failures; adds an endpoint not listed in the phase capabilities.

**Recommendation:** **Option A** — the upload-completion call is mandatory in the multipart protocol anyway, so using it as the trigger keeps dev and prod identical, and queue retries with a terminal `failed` state (with reason) give automatic recovery from transient errors while keeping failures observable in the database.

**Decision:** A (draft → processing → ready | failed, completion-triggered, retries then failed)
**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | BullMQ on Redis | A (BullMQ on Redis) |
| TD-02 | Backend | Upload Strategy for Files up to 10GB | Presigned S3 multipart, direct to storage | A (Presigned S3 multipart, direct to storage) |
| TD-03 | Backend | Object Storage Client, Key Layout and Endpoints | AWS SDK v3, single private bucket, internal + public endpoints | A (AWS SDK v3, single private bucket, internal + public endpoints) |
| TD-04 | Backend | Video Worker Runtime | Same codebase, separate entrypoint and container | A (Same codebase, separate entrypoint and container) |
| TD-05 | Backend | Metadata Extraction and Thumbnail Generation | System ffprobe/ffmpeg via execFile over presigned URL | A (System ffprobe/ffmpeg via execFile over presigned URL) |
| TD-06 | Backend | Unique Video URL Strategy | Random base62 11-char slug + unique index + retry | A (Random base62 11-char slug + unique index + retry) |
| TD-07 | Backend | Streaming and Download Delivery | 302 redirect to short-lived presigned GET URL | A (302 redirect to short-lived presigned GET URL) |
| TD-08 | Backend | Video Status Lifecycle and Failure Handling | draft → processing → ready/failed, completion-triggered, retries then failed | A (draft → processing → ready/failed, completion-triggered, retries then failed) |
