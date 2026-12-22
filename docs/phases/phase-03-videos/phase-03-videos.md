---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-21T17:01:37-0300"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-21T17:01:37-0300"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-21T16:06:00-0300"
  docs/project-plan.md: "2026-12-18T17:10:09-0300"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-18T17:10:09-0300"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-02-auth/context.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-18T17:10:09-0300"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-18T17:10:09-0300"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o upload de vídeos de até 10GB sem travar o sistema (pré-cadastro automático como rascunho, envio direto ao object storage), o processamento automático em segundo plano via fila e worker (extração de duração/metadados e geração de thumbnail), uma URL única por vídeo e a reprodução via streaming e download — com storage, fila e worker subindo no Docker Compose junto com o backend.

---

## Step Implementations

### SI-03.1 — Infra: dependências, Redis, MinIO e FFmpeg no ambiente

**Description:** Adiciona as dependências decididas e sobe a fila (Redis) e o object storage (MinIO) no Docker Compose, além de instalar FFmpeg na imagem de desenvolvimento compartilhada — pré-requisito de todos os SIs seguintes.

**Technical actions:**

1. Instalar `bullmq`, `@nestjs/bullmq`, `ioredis`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` em `nestjs-project/package.json` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-03`)
2. Adicionar o serviço `redis` (`redis:7-alpine`, `--appendonly yes`, volume nomeado, healthcheck `redis-cli ping`) em `nestjs-project/compose.yaml` (per `phase-03-videos/TD-01` — "Redis container (with AOF on)")
3. Adicionar o serviço `minio` (`cgr.dev/chainguard/minio`, `server /data --console-address :9001`, volume nomeado, portas `9000`/`9001`, healthcheck em `/minio/health/live`) em `nestjs-project/compose.yaml` (per `phase-03-videos/TD-03`)
4. Fazer `nestjs-api` depender de `redis` e `minio` saudáveis em `compose.yaml` — hosts sempre pelo nome do serviço Compose (regra Docker Networking do `CLAUDE.md`)
5. Instalar `ffmpeg` (inclui `ffprobe`) via `apt-get` em `nestjs-project/Dockerfile.dev`, imagem compartilhada por `nestjs-api` e `video-worker` (per `phase-03-videos/TD-05`; validation DG-1)

**Tests:**

_(empty — SI de infraestrutura; os serviços são exercitados pelos testes de integração/E2E dos SIs SI-03.3 em diante)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `db`, `mailpit`, `redis` e `minio` com status `healthy`
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec nestjs-api ffmpeg -version` terminam com código 0
- `docker compose exec redis redis-cli CONFIG GET appendonly` retorna `yes`

---

### SI-03.2 — Namespaces de configuração de storage e fila

**Description:** Cria os namespaces `storage` e `queue` seguindo a convenção herdada da Fase 01 (um `registerAs` por domínio, validação Joi centralizada), para que API e worker leiam endpoints, credenciais e expirações do ambiente.

**Technical actions:**

1. Criar `src/config/storage.config.ts` — `registerAs('storage', …)` com `endpoint` (`S3_ENDPOINT`), `publicEndpoint` (`S3_PUBLIC_ENDPOINT`), `region` (`S3_REGION`), `accessKeyId` (`S3_ACCESS_KEY`), `secretAccessKey` (`S3_SECRET_KEY`), `bucket` (`S3_BUCKET`), `uploadPartUrlExpirationSeconds` (`UPLOAD_PART_URL_EXPIRATION_SECONDS`), `playbackUrlExpirationSeconds` (`PLAYBACK_URL_EXPIRATION_SECONDS`) (per `phase-03-videos/TD-03`, `phase-03-videos/TD-02`, `phase-03-videos/TD-07`)
2. Criar `src/config/queue.config.ts` — `registerAs('queue', …)` com `host` (`REDIS_HOST`) e `port` (`REDIS_PORT`) (per `phase-03-videos/TD-01`)
3. Estender `src/config/env.validation.ts` — `S3_ENDPOINT` (uri, default `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (uri, default `http://localhost:9000` — endereço alcançável pelo cliente fora da rede Compose), `S3_REGION` (default `us-east-1`), `S3_ACCESS_KEY`/`S3_SECRET_KEY` (required), `S3_BUCKET` (default `streamtube-videos`), `UPLOAD_PART_URL_EXPIRATION_SECONDS` (default `3600`), `PLAYBACK_URL_EXPIRATION_SECONDS` (default `21600`), `REDIS_HOST` (default `redis`), `REDIS_PORT` (default `6379`) — convenção herdada `allowUnknown: true`, `abortEarly: false`
4. Registrar `storageConfig` e `queueConfig` no `load` do `ConfigModule.forRoot` em `src/app.module.ts`
5. Atualizar `nestjs-project/.env.example` com as novas chaves (hosts `minio`/`redis`, nomes de serviço Compose) e passar as credenciais do MinIO (`MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` a partir de `S3_ACCESS_KEY`/`S3_SECRET_KEY`) ao serviço `minio` em `compose.yaml`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` (chaves de storage/fila) | Integration: defaults e chaves obrigatórias | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 — os serviços `minio`/`redis` precisam existir para receber as credenciais e hosts

**Acceptance criteria:**

- Subir a aplicação sem `S3_ACCESS_KEY` ou `S3_SECRET_KEY` falha na validação de ambiente citando as chaves ausentes
- Subir a aplicação sem `S3_ENDPOINT`, `S3_BUCKET`, `REDIS_HOST` e `REDIS_PORT` usa os defaults `http://minio:9000`, `streamtube-videos`, `redis` e `6379`
- `UPLOAD_PART_URL_EXPIRATION_SECONDS` e `PLAYBACK_URL_EXPIRATION_SECONDS` ausentes resultam em `3600` e `21600`

---

### SI-03.3 — Módulo de storage (S3/MinIO)

**Description:** Encapsula todo acesso ao object storage num `StorageService` reutilizado por API e worker, com cliente interno (operações de servidor) e cliente público (assinatura de URLs entregues ao cliente).

**Technical actions:**

1. Criar `src/storage/storage.module.ts` (exporta `StorageService`) e `src/storage/storage.service.ts` — dois `S3Client` com `forcePathStyle: true`: um em `storage.endpoint` e outro em `storage.publicEndpoint`, só para presign (per `phase-03-videos/TD-03`)
2. Implementar `onModuleInit` em `StorageService` — `HeadBucket` e, se o bucket não existir, `CreateBucket` (a imagem do MinIO não traz `mc`; o bucket privado único é garantido pela aplicação) (per `phase-03-videos/TD-03`)
3. Implementar as operações de multipart em `StorageService` — `createMultipartUpload(key, contentType)`, `presignUploadPart(key, uploadId, partNumber)` (cliente público, `expiresIn = uploadPartUrlExpirationSeconds`), `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)` (per `phase-03-videos/TD-02`)
4. Implementar as operações de objeto em `StorageService` — `getObjectSize(key)` (`HeadObject`), `deleteObject(key)`, `putObject(key, body, contentType)`, `presignGetObject(key, { public, expiresIn, contentType?, contentDisposition? })` — URL interna para o worker, URL pública com `ResponseContentType`/`ResponseContentDisposition` para stream/download (per `phase-03-videos/TD-03`, `phase-03-videos/TD-05`, `phase-03-videos/TD-07`)
5. Atualizar `.claude/skills/testing-guide-nestjs-project/references/external-systems.md` — object storage testado contra o MinIO real do Compose, em vez de filesystem local (validation IC-1)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |
| `StorageService` | Integration: MinIO real — bucket garantido, multipart completo via URLs pré-assinadas, tamanho, put/delete, URL de GET com `Content-Disposition` | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.2 — `storageConfig` fornece endpoints, credenciais e expirações

**Acceptance criteria:**

- Na inicialização, um bucket `S3_BUCKET` inexistente é criado no MinIO; um já existente é mantido sem erro
- Uma URL de `UploadPart` pré-assinada aceita um `PUT` direto no storage e retorna um `ETag` utilizável em `CompleteMultipartUpload`
- Após completar o multipart, `getObjectSize` retorna o total de bytes enviados
- Uma URL de `GetObject` pré-assinada com `contentDisposition` responde com o header `Content-Disposition: attachment; …`
- Uma URL de `GetObject` pré-assinada responde `206 Partial Content` a uma requisição com `Range: bytes=0-99`

---

### SI-03.4 — Entidade Video e migration CreateVideos

**Description:** Introduz a entidade `Video` do domínio de vídeos, ligada ao canal, com o ciclo de vida de processamento e os campos de upload/metadados, mais a migration que cria a tabela.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — `@Entity('videos')` com os campos de `### Data Model → Video` (`channel_id`, `slug`, `title`, `status`, `original_file_name`, `content_type`, `file_size_bytes`, `storage_key`, `upload_id`, `thumbnail_key`, `duration_seconds`, `metadata`, `failure_reason`, `created_at`, `updated_at`), enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`) e transformers `bigint`/`numeric` → `number` (per `phase-03-videos/TD-08`, `phase-03-videos/TD-05`)
2. Declarar `@ManyToOne(() => Channel)` + `@JoinColumn({ name: 'channel_id' })` em `Video` com `onDelete: 'CASCADE'`, `@Index()` em `channel_id` e `unique` em `slug` (per `phase-03-videos/TD-06`)
3. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` via `npm run migration:generate` — cria `videos_status_enum`, a tabela `videos`, o índice único de `slug`, o índice de `channel_id` e a FK para `channels`; `down` desfaz na ordem inversa
4. Atualizar `src/database/migrations.integration-spec.ts` — incluir `videos` em `MANAGED_TABLES`, a nova migration na lista e remover também os tipos enum (`videos_status_enum`, `verification_tokens_type_enum`) no reset, para que a suíte rode de forma repetível
5. Atualizar `cleanAllTables` em `src/test/create-test-data-source.ts` — apagar `videos` antes de `channels`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: default `draft`, unicidade de `slug`, FK/cascade com `channels`, `file_size_bytes` > 2³¹ preservado como `number` | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration | Integration: `up` cria tabela/enum/índices; `down` remove | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none _(depende apenas da entidade `Channel` da Fase 02)_

**Acceptance criteria:**

- Inserir um vídeo sem `status` persiste `status = 'draft'`
- Inserir dois vídeos com o mesmo `slug` viola a constraint única (`23505`)
- Inserir um vídeo com `channel_id` inexistente viola a FK; apagar o canal remove seus vídeos
- `file_size_bytes = 10737418240` é lido de volta como o número `10737418240`
- `npm run migration:run` seguido de `migration:revert` deixa o banco sem a tabela `videos` e sem o tipo `videos_status_enum`

---

### SI-03.5 — Geração de slug e exceções de domínio de vídeos

**Description:** Fornece o gerador de slug base62 da URL única e as exceções de domínio do `### Error Catalog`, usadas pelos endpoints dos SIs seguintes.

**Technical actions:**

1. Criar `src/videos/slug.util.ts` — `generateVideoSlug()` com 11 caracteres de `[0-9A-Za-z]` escolhidos por `randomInt` de `node:crypto` (per `phase-03-videos/TD-06`)
2. Adicionar em `src/common/exceptions/domain.exception.ts` as classes `ChannelNotFoundException` (`CHANNEL_NOT_FOUND`, 404), `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `VideoAccessDeniedException` (`VIDEO_ACCESS_DENIED`, 403), `VideoUploadNotInProgressException` (`VIDEO_UPLOAD_NOT_IN_PROGRESS`, 409), `InvalidPartNumberException` (`INVALID_PART_NUMBER`, 400), `UploadIncompleteException` (`UPLOAD_INCOMPLETE`, 400), `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 400) — envelope herdado (per `phase-02-auth/TD-07`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generateVideoSlug` | Unit: tamanho 11, alfabeto base62, valores distintos em chamadas sucessivas | `src/videos/slug.util.spec.ts` |
| `DomainExceptionFilter` (novas exceções) | Unit: mapeamento `{ statusCode, error, message }` | `src/common/filters/domain-exception.filter.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `generateVideoSlug()` retorna sempre uma string que casa `^[0-9A-Za-z]{11}$`
- Uma `VideoNotFoundException` lançada por um service resulta em `{ statusCode: 404, error: 'VIDEO_NOT_FOUND', message: … }`
- Uma `VideoUploadNotInProgressException` resulta em `409` com `error: 'VIDEO_UPLOAD_NOT_IN_PROGRESS'`

---

### SI-03.6 — Pré-cadastro do vídeo como rascunho (POST /videos)

**Description:** Entrega o início do upload: cria o vídeo `draft` no canal do usuário com slug único e abre o multipart upload no storage, devolvendo o plano de partes — sem que bytes de vídeo passem pela API.

**Technical actions:**

1. Adicionar `findByUserId(userId)` em `src/channels/channels.service.ts` — a busca do canal pertence ao domínio de canais (princípio de responsabilidade única do `CLAUDE.md`)
2. Criar `src/videos/dto/create-video.dto.ts` com os campos e regras de `### API Contracts → POST /videos` e `#### Validation Rules — Upload handshake` (`title`, `fileName`, `fileSize` ≤ `10737418240`, `contentType` `video/*`) (per `phase-03-videos/TD-02`; validation AMB-3)
3. Criar `src/videos/videos.service.ts` — `createDraft(userId, dto)`: resolve o canal (`ChannelNotFoundException` se ausente), gera slug com retry em `23505` na coluna `slug` (mesmo padrão de `ChannelsService`), persiste `draft` com `storage_key = videos/{id}/original`, chama `StorageService.createMultipartUpload` e grava `upload_id`; responde `partSize = 104857600` e `partCount = ceil(fileSize / partSize)` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
4. Criar `src/videos/videos.controller.ts` (`@Controller('videos')`, `@SkipThrottle()` per `phase-02-auth/TD-08`, `@ApiTags('videos')`, `@ApiBearerAuth()`, `@ApiResponse` com `ApiErrorEnvelope` per `openapi-docs-nestjs/TD-01`) com `POST /videos` → `201` e `@CurrentUser()`
5. Criar `src/videos/videos.module.ts` (importa `TypeOrmModule.forFeature([Video])`, `ChannelsModule`, `StorageModule`) e registrar `VideosModule` em `src/app.module.ts`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |
| `VideosService.createDraft` | Integration: DB + MinIO reais — draft persistido, `upload_id` gravado, retry de slug em colisão, canal ausente | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: canal encontrado / ausente | `src/channels/channels.service.integration-spec.ts` |
| `POST /videos` | E2E: 201 + shape, 400 validação (`fileSize` > 10 GiB, `contentType` não-vídeo), 401 sem token | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.3 — `StorageService.createMultipartUpload`; SI-03.4 — entidade `Video`; SI-03.5 — slug e exceções

**Acceptance criteria:**

- `POST /videos` autenticado com `{ title, fileName, fileSize: 262144000, contentType: 'video/mp4' }` retorna `201` com `status: 'draft'`, `slug` de 11 caracteres, `upload.partSize: 104857600` e `upload.partCount: 3`
- Após o `201`, a tabela `videos` contém o registro em `draft` ligado ao canal do usuário, com `upload_id` preenchido
- `POST /videos` com `fileSize: 10737418241` retorna `400` com `error: 'VALIDATION_ERROR'`
- `POST /videos` com `contentType: 'image/png'` retorna `400` com `error: 'VALIDATION_ERROR'`
- `POST /videos` sem `Authorization` retorna `401`

---

### SI-03.7 — Assinatura sob demanda das URLs de partes (POST /videos/:id/upload-parts)

**Description:** Permite ao dono enviar (e retomar) o arquivo direto ao storage, entregando URLs de `UploadPart` pré-assinadas com validade de 1 hora para as partes solicitadas.

**Technical actions:**

1. Criar `src/videos/dto/sign-upload-parts.dto.ts` — `partNumbers` (1–100 itens únicos, inteiros ≥ 1) conforme `#### Validation Rules — Upload handshake`
2. Implementar `VideosService.signUploadParts(userId, videoId, partNumbers)` — carrega o vídeo com o canal (`VideoNotFoundException`), checa dono (`VideoAccessDeniedException`), exige `status = draft` (`VideoUploadNotInProgressException`), valida cada número contra `partCount` (`InvalidPartNumberException`) e assina cada parte via `StorageService.presignUploadPart` (per `phase-03-videos/TD-02`)
3. Expor `POST /videos/:id/upload-parts` em `VideosController` (`ParseUUIDPipe`, `200`) com `{ parts: [{ partNumber, url }], expiresIn }` (per `### API Contracts`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.signUploadParts` | Integration: URLs válidas para PUT no MinIO, dono/status/partNumber | `src/videos/videos.service.integration-spec.ts` |
| `POST /videos/:id/upload-parts` | E2E: 200 + shape, 403 outro usuário, 404 id inexistente, 400 `INVALID_PART_NUMBER`, 400 validação | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.6 — vídeo `draft` com `upload_id`

**Acceptance criteria:**

- `POST /videos/:id/upload-parts` pelo dono com `{ partNumbers: [1, 2] }` retorna `200` com duas URLs e `expiresIn: 3600`
- Um `PUT` de bytes numa URL retornada é aceito pelo storage e devolve `ETag`
- A mesma chamada por outro usuário autenticado retorna `403` com `error: 'VIDEO_ACCESS_DENIED'`
- `{ partNumbers: [4] }` para um vídeo com `partCount = 3` retorna `400` com `error: 'INVALID_PART_NUMBER'`
- A chamada para um id inexistente retorna `404` com `error: 'VIDEO_NOT_FOUND'`

---

### SI-03.8 — Conclusão do upload e enfileiramento do processamento (POST /videos/:id/upload-completion)

**Description:** Fecha o multipart upload, confere o tamanho armazenado, move o vídeo para `processing` e publica o job `process-video` na fila `video-processing`, disparando o processamento automático.

**Technical actions:**

1. Criar `src/videos/video-processing.constants.ts` (`VIDEO_PROCESSING_QUEUE = 'video-processing'`, `PROCESS_VIDEO_JOB = 'process-video'`); registrar `BullModule.forRootAsync` (conexão `queue.host`/`queue.port`) em `src/app.module.ts` e `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })` em `VideosModule` (per `phase-03-videos/TD-01`)
2. Criar `src/videos/dto/complete-upload.dto.ts` — `parts` (1–10000 itens `{ partNumber ≥ 1, etag não-vazio }`, `@ValidateNested` + `@Type`) conforme `#### Validation Rules — Upload handshake`
3. Implementar `VideosService.completeUpload(userId, videoId, parts)` — checagens de dono/`draft`; `StorageService.completeMultipartUpload` (erro do storage → `UploadIncompleteException`); `getObjectSize` ≠ `file_size_bytes` ou > 10 GiB → apaga o objeto, grava `failed` + `failure_reason` e lança `UploadSizeMismatchException`; senão grava `status = processing`, `upload_id = null` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`)
4. Após o commit de `processing`, `queue.add(PROCESS_VIDEO_JOB, { videoId }, { jobId: videoId, attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`; se `add` falhar, reverter para `draft` e propagar o erro (per `phase-03-videos/TD-08`, `### Events/Messages`)
5. Expor `POST /videos/:id/upload-completion` em `VideosController` (`ParseUUIDPipe`, `200`) com `{ id, slug, title, status }`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Integration: DB + MinIO + Redis reais — `processing` + job na fila com `jobId = videoId`, size mismatch → `failed`, ETag inválido → `UPLOAD_INCOMPLETE` | `src/videos/videos.service.integration-spec.ts` |
| `VideosService.completeUpload` (falha do `queue.add`) | Unit: revert para `draft` (queue e repositório mockados) | `src/videos/videos.service.spec.ts` |
| `POST /videos/:id/upload-completion` | E2E: fluxo completo POST → partes → PUT no MinIO → completion 200, 409 repetido, 400 validação | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.7 — partes enviadas via URLs pré-assinadas; SI-03.2 — `queueConfig`

**Acceptance criteria:**

- `POST /videos/:id/upload-completion` com as partes/ETags enviadas retorna `200` com `status: 'processing'`
- Após o `200`, a fila `video-processing` contém o job `process-video` com id igual ao `videoId` e payload `{ videoId }`
- Repetir a chamada para o mesmo vídeo retorna `409` com `error: 'VIDEO_UPLOAD_NOT_IN_PROGRESS'` e não cria um segundo job
- Completar um upload cujo objeto tem tamanho diferente do `fileSize` declarado retorna `400` com `error: 'UPLOAD_SIZE_MISMATCH'`; o vídeo fica `failed` com `failure_reason` e o objeto é removido do storage
- Completar com um `etag` inválido retorna `400` com `error: 'UPLOAD_INCOMPLETE'` e o vídeo permanece `draft`

---

### SI-03.9 — Extração de metadados e thumbnail com FFmpeg

**Description:** Encapsula as chamadas a `ffprobe`/`ffmpeg` sobre uma URL do storage, lendo só cabeçalho e um frame via range requests, para obter duração/metadados e a thumbnail JPEG.

**Technical actions:**

1. Criar `src/video-processing/ffmpeg.service.ts` — `probe(url)`: `execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url])` → `{ durationSeconds, width, height, videoCodec, audioCodec, formatName, bitRate, sizeBytes }`; sem stream de vídeo → `NotAVideoError` (per `phase-03-videos/TD-05`)
2. Implementar `extractThumbnail(url, durationSeconds)` em `FfmpegService` — `execFile('ffmpeg', ['-ss', <10% da duração ou 0>, '-i', url, '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'])` com saída em `Buffer` (per `phase-03-videos/TD-05`)
3. Commitar o fixture `test/fixtures/sample.mp4` (poucos segundos, gerado com `ffmpeg -f lavfi -i testsrc` + `sine`, poucos KB) usado pelos testes de processamento (validation DG-1)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegService` | Integration: binários reais sobre o fixture servido pelo MinIO via URL pré-assinada — duração/codecs/dimensões, JPEG ≤ 1280 px, arquivo não-vídeo → `NotAVideoError` | `src/video-processing/ffmpeg.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — FFmpeg na imagem; SI-03.3 — URL pré-assinada interna

**Acceptance criteria:**

- `probe` do fixture retorna `durationSeconds` > 0, `videoCodec: 'h264'`, `width`/`height` do fixture e `formatName` contendo `mp4`
- `extractThumbnail` retorna bytes que começam com o marcador JPEG `FF D8` e largura ≤ 1280
- `probe` de um objeto com bytes que não são vídeo lança `NotAVideoError`

---

### SI-03.10 — Video worker: consumo da fila e transição para ready/failed

**Description:** Entrega o processamento automático em segundo plano: um processo separado (mesmo código, outro entrypoint e container) consome `process-video`, persiste metadados e thumbnail e conclui o ciclo `processing → ready | failed` no banco.

**Technical actions:**

1. Criar `src/video-processing/video-processing.service.ts` — `process(videoId, isFinalAttempt)`: ignora vídeo inexistente ou `status ≠ processing`; URL interna via `StorageService.presignGetObject`; `FfmpegService.probe` + `extractThumbnail`; `putObject('videos/{id}/thumbnail.jpg', …, 'image/jpeg')`; grava `duration_seconds`, `metadata`, `thumbnail_key`, `status = ready`. Em erro: se `NotAVideoError` ou `isFinalAttempt`, grava `failed` + `failure_reason`; `NotAVideoError` é relançado como `UnrecoverableError` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-08`, `### Events/Messages`)
2. Criar `src/video-processing/video-processing.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost`; `process(job)` delega com `isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1)` (per `phase-03-videos/TD-01`; `library-refs.md → bullmq`)
3. Criar `src/video-processing/worker.module.ts` — `ConfigModule` (mesma validação/namespaces), `TypeOrmModule.forRootAsync` e `BullModule.forRootAsync` (conexão com `maxRetriesPerRequest: null`, per `library-refs.md → ioredis`), `TypeOrmModule.forFeature([Video])`, `StorageModule`, `BullModule.registerQueue`, providers `FfmpegService`/`VideoProcessingService`/`VideoProcessingProcessor`; extrair as factories de TypeORM e BullMQ para `src/database/typeorm-options.factory.ts` e `src/config/bullmq-options.factory.ts`, usadas também por `AppModule` (per `phase-03-videos/TD-04`)
4. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks()`; script `start:worker` (`ts-node -r tsconfig-paths/register src/worker.ts`) em `package.json` (per `phase-03-videos/TD-04`)
5. Adicionar o serviço `video-worker` em `compose.yaml` — mesmo `Dockerfile.dev` (com FFmpeg) e volume do `nestjs-api`, `env_file: .env`, `command: npm run start:worker`, `depends_on` `db`/`redis`/`minio` saudáveis, `restart: unless-stopped` (per `phase-03-videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation | `src/video-processing/worker.module.spec.ts` |
| `VideoProcessingService` | Integration: DB + MinIO + FFmpeg reais — `ready` com metadados/thumbnail, status ≠ `processing` ignorado, não-vídeo → `failed`, falha não-final mantém `processing` | `src/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Unit: cálculo de `isFinalAttempt` a partir de `attemptsMade`/`opts.attempts` (service mockado) | `src/video-processing/video-processing.processor.spec.ts` |
| Fila → worker (ciclo completo) | Integration: job adicionado no Redis real é consumido pelo `WorkerModule` e o vídeo chega a `ready` | `src/video-processing/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.8 — job publicado na fila; SI-03.9 — `FfmpegService`

**Acceptance criteria:**

- Com `video-worker` rodando, um vídeo cujo upload foi concluído passa de `processing` para `ready` sem ação do usuário, com `duration_seconds`, `metadata` e `thumbnail_key` preenchidos
- O objeto `videos/{id}/thumbnail.jpg` existe no bucket após o vídeo ficar `ready`
- Um arquivo enviado que não é vídeo termina em `failed` com `failure_reason` preenchido, sem novas tentativas
- Um erro transitório na primeira tentativa mantém o vídeo em `processing` e o job é reexecutado; erro na 3ª tentativa grava `failed`
- `docker compose up -d` sobe `video-worker` conectado a `redis`, `db` e `minio` pelos nomes de serviço

---

### SI-03.11 — Streaming e download (GET /videos/:slug/stream e /download)

**Description:** Entrega a reprodução sem download completo e o download do arquivo pela URL única do vídeo, com a API decidindo o acesso e o storage servindo os bytes (range/206) via redirect para URL pré-assinada.

**Technical actions:**

1. Implementar `VideosService.getPlaybackUrl(slug, disposition)` — busca por `slug` com `status = ready` (senão `VideoNotFoundException`); `StorageService.presignGetObject` público com `expiresIn = playbackUrlExpirationSeconds`, `ResponseContentType = content_type` e, para download, `ResponseContentDisposition = attachment; filename="{original_file_name}"` (per `phase-03-videos/TD-07`)
2. Expor `GET /videos/:slug/stream` e `GET /videos/:slug/download` em `VideosController` — `@Public()`, resposta `302` com `Location` (`res.redirect`), documentados com `@ApiResponse({ status: 302 })` e `404` (per `phase-03-videos/TD-07`; validation AMB-1)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getPlaybackUrl` | Integration: só `ready` resolve; URL de download com `Content-Disposition` | `src/videos/videos.service.integration-spec.ts` |
| `GET /videos/:slug/stream`, `GET /videos/:slug/download` | E2E: 302 anônimo para `ready`, `Location` responde `206` com `Range`, download com `attachment`, 404 para `draft`/slug inexistente | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.6 — `VideosController`/`VideosService`; SI-03.3 — presign público

**Acceptance criteria:**

- `GET /videos/{slug}/stream` sem autenticação, para um vídeo `ready`, retorna `302` com `Location` apontando para o storage
- Um `GET` no `Location` com `Range: bytes=0-1023` retorna `206 Partial Content` com 1024 bytes e `Content-Type` do vídeo
- `GET /videos/{slug}/download` retorna `302`; o `Location` responde com `Content-Disposition: attachment; filename="{fileName}"`
- `GET /videos/{slug}/stream` para um vídeo em `draft`, `processing` ou `failed` retorna `404` com `error: 'VIDEO_NOT_FOUND'`
- `GET /videos/XXXXXXXXXXX/stream` (slug inexistente) retorna `404` com `error: 'VIDEO_NOT_FOUND'`

---

### SI-03.12 — Contrato OpenAPI e documentação do módulo de vídeos

**Description:** Mantém o contrato exportado e a documentação do repositório coerentes com o código entregue nesta fase.

**Technical actions:**

1. Regenerar `nestjs-project/openapi.json` com `npm run openapi:export` incluindo os endpoints de `videos` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`)
2. Atualizar `nestjs-project/CLAUDE.md` — serviços `redis`, `minio`, `video-worker`; verificação de prontidão deles; script `start:worker`; FFmpeg na imagem
3. Atualizar o `CLAUDE.md` raiz — seção de vídeos (módulo `src/videos/`, worker `src/video-processing/` + `src/worker.ts`, storage `src/storage/`, fila BullMQ/Redis, endpoints e ciclo `draft → processing → ready | failed`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `openapi.json` (paths de `videos`) | Integration: export contém os 5 endpoints | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.11 — todos os endpoints existentes; SI-03.10 — worker existente

**Acceptance criteria:**

- `openapi.json` contém `POST /videos`, `POST /videos/{id}/upload-parts`, `POST /videos/{id}/upload-completion`, `GET /videos/{slug}/stream` e `GET /videos/{slug}/download`
- `GET /api/docs` (com `SWAGGER_ENABLED=true`) lista a tag `videos`
- Os comandos e serviços citados nos `CLAUDE.md` existem em `package.json` e `compose.yaml`

---

## Technical Specifications

### Data Model

#### Video

Table `videos`. Owned by the videos domain (`src/videos/`). The `status` column is the **processing lifecycle only** (validation AMB-2): Phase 04 adds publication/visibility as a separate dimension and does not reuse this enum.

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated (`uuid_generate_v4()`) |
| channel_id | uuid | not null, FK → `channels.id` (`ON DELETE CASCADE`) |
| slug | varchar(11) | unique, not null — random base62 (`[0-9A-Za-z]`) generated at pre-registration (per `phase-03-videos/TD-06`) |
| title | varchar(100) | not null (validation AMB-3) |
| status | enum `videos_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` (per `phase-03-videos/TD-08`) |
| original_file_name | varchar(255) | not null (validation AMB-3) |
| content_type | varchar(100) | not null (validation AMB-3) |
| file_size_bytes | bigint | not null — declared size, `1 … 10737418240` (10 GiB, per `phase-03-videos/TD-02`); mapped to `number` in TypeScript via column transformer |
| storage_key | varchar(255) | not null — `videos/{id}/original` (per `phase-03-videos/TD-03`) |
| upload_id | varchar(1024) | nullable — S3 multipart `UploadId` while `status = draft`; set to `null` when the upload is completed (per `phase-03-videos/TD-02`) |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg`, set by the worker (per `phase-03-videos/TD-03`, `phase-03-videos/TD-05`) |
| duration_seconds | numeric(12,3) | nullable — set by the worker; mapped to `number` via transformer (per `phase-03-videos/TD-05`) |
| metadata | jsonb | nullable — `{ width, height, videoCodec, audioCodec, formatName, bitRate, sizeBytes }` (per `phase-03-videos/TD-05`) |
| failure_reason | text | nullable — set when `status = failed` (per `phase-03-videos/TD-08`) |
| created_at | timestamp | default now() |
| updated_at | timestamp | default now(), auto-updated |

**Relations:** `Channel` has many `Video` (one-to-many); `Video` belongs to one `Channel` (`@ManyToOne`, `JoinColumn channel_id`).
**Indexes:** unique on `slug`; index on `channel_id`.
**Status lifecycle (per `phase-03-videos/TD-08`):** `draft` (pre-registered, upload in progress) → `processing` (upload completed, job enqueued) → `ready` (metadata + thumbnail persisted) | `failed` (last processing attempt failed, or upload size check failed — `failure_reason` filled). No other transitions in this phase.
**Migration:** `src/database/migrations/<timestamp>-CreateVideos.ts` creates the enum type, the table, the unique/FK constraints and the `channel_id` index; `down` drops them in reverse order.

### API Contracts

All endpoints live under `VideosController` (`@Controller('videos')`). Error bodies follow the inherited envelope `{ statusCode, error, message }` (per `phase-02-auth/TD-07`); validation errors use `error: 'VALIDATION_ERROR'`. The controller is exempt from the auth-scoped rate limiter (`@SkipThrottle()`, per `phase-02-auth/TD-08` — throttling is scoped to auth flows). JSON responses use camelCase.

#### POST /videos (SI-03.6)

Pre-registers the video as `draft` and opens the S3 multipart upload (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`). No video bytes are sent to the API.

**Request headers:**
- Authorization: Bearer {accessToken}
- Content-Type: application/json

**Request body:**
- title: string, required — trimmed, 1–100 characters
- fileName: string, required — 1–255 characters
- fileSize: integer, required — `1 … 10737418240` (10 GiB)
- contentType: string, required — must start with `video/` (max 100 characters)

**Response 201:**
- id: string (uuid)
- slug: string (11 chars, base62)
- title: string
- status: `"draft"`
- upload: object
  - partSize: integer — `104857600` (100 MiB, per `phase-03-videos/TD-02`)
  - partCount: integer — `ceil(fileSize / partSize)`

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation (including `fileSize` above 10 GiB or non-`video/*` content type)
- 401 UNAUTHORIZED: missing/invalid access token (global `JwtAuthGuard`)
- 404 CHANNEL_NOT_FOUND: authenticated user has no channel

---

#### POST /videos/:id/upload-parts (SI-03.7)

Signs `UploadPart` URLs on demand (per `phase-03-videos/TD-02`): URLs expire after `UPLOAD_PART_URL_EXPIRATION_SECONDS` (default `3600`); a resumed upload asks for fresh URLs for the parts still missing.

**Request headers:**
- Authorization: Bearer {accessToken}
- Content-Type: application/json

**Request path parameters:**
- id: string (uuid) — video id

**Request body:**
- partNumbers: integer[], required — 1–100 unique items, each `1 … partCount`

**Response 200:**
- parts: array of `{ partNumber: integer, url: string }` — presigned `PUT` URLs built with the public endpoint (per `phase-03-videos/TD-03`)
- expiresIn: integer — seconds

**Error responses:**
- 400 VALIDATION_ERROR: body/path fails validation
- 400 INVALID_PART_NUMBER: a part number is greater than the video's `partCount`
- 401 UNAUTHORIZED
- 403 VIDEO_ACCESS_DENIED: the video belongs to another user's channel
- 404 VIDEO_NOT_FOUND: no video with this id
- 409 VIDEO_UPLOAD_NOT_IN_PROGRESS: video `status` is not `draft`

---

#### POST /videos/:id/upload-completion (SI-03.8)

Completes the multipart upload, checks the stored object size, moves the video to `processing` and enqueues the processing job (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`).

**Request headers:**
- Authorization: Bearer {accessToken}
- Content-Type: application/json

**Request path parameters:**
- id: string (uuid)

**Request body:**
- parts: array, required — 1–10000 items of `{ partNumber: integer ≥ 1, etag: string (non-empty) }`

**Response 200:**
- id: string (uuid)
- slug: string
- title: string
- status: `"processing"`

**Error responses:**
- 400 VALIDATION_ERROR
- 400 UPLOAD_INCOMPLETE: the storage rejected `CompleteMultipartUpload` (missing/invalid parts or ETags)
- 400 UPLOAD_SIZE_MISMATCH: stored object size differs from the declared `fileSize` (or exceeds 10 GiB) — object is deleted and the video is marked `failed`
- 401 UNAUTHORIZED
- 403 VIDEO_ACCESS_DENIED
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_UPLOAD_NOT_IN_PROGRESS

---

#### GET /videos/:slug/stream (SI-03.11)

Public (`@Public()`, validation AMB-1). Resolves the slug and redirects to a presigned `GetObject` URL; the storage serves `Range` requests with `206 Partial Content` (per `phase-03-videos/TD-07`). Under the strict-BFF frontend the Route Handler relays the `Location` with `redirect: 'manual'` (TD-07 revision 2026-12-21).

**Request path parameters:**
- slug: string — 11 chars `[0-9A-Za-z]`

**Response 302:**
- Location: presigned URL (public endpoint, `ResponseContentType = content_type`), valid `PLAYBACK_URL_EXPIRATION_SECONDS` (default `21600` = 6 h)
- Body: none

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug does not exist or `status` is not `ready`

---

#### GET /videos/:slug/download (SI-03.11)

Public (`@Public()`). Same as stream, but the presigned URL carries `ResponseContentDisposition = attachment; filename="{original_file_name}"` (per `phase-03-videos/TD-07`).

**Request path parameters:**
- slug: string

**Response 302:**
- Location: presigned download URL (valid `PLAYBACK_URL_EXPIRATION_SECONDS`)

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug does not exist or `status` is not `ready`

---

#### Validation Rules — Upload handshake

- `title`: required, string, trimmed, 1–100
- `fileName`: required, string, 1–255
- `fileSize`: required, integer, min 1, max 10737418240
- `contentType`: required, string, max 100, matches `^video\/[\w.+-]+$`
- `partNumbers`: required, array 1–100, unique, each integer ≥ 1
- `parts`: required, array 1–10000, each `{ partNumber: integer ≥ 1, etag: non-empty string }`
- `:id`: UUID (`ParseUUIDPipe`) — invalid UUID → 400

### Authorization Matrix

"Owner" = authenticated user whose channel (`channels.user_id`) owns the video (`videos.channel_id`).

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ (401) | ✓ (creates a video in own channel) | — |
| POST /videos/:id/upload-parts | ✗ (401) | ✗ (403) | ✓ |
| POST /videos/:id/upload-completion | ✗ (401) | ✗ (403) | ✓ |
| GET /videos/:slug/stream | ✓ (only `ready`) | ✓ (only `ready`) | ✓ (only `ready`) |
| GET /videos/:slug/download | ✓ (only `ready`) | ✓ (only `ready`) | ✓ (only `ready`) |

Stream/download access for non-`ready` videos answers `404` for everyone in this phase (validation AMB-1); visibility rules (público/unlisted) arrive in Phase 04.

### Error Catalog

Inherited envelope `{ statusCode, error, message }` (per `phase-02-auth/TD-07`). New domain exceptions extend `DomainException` in `src/common/exceptions/domain.exception.ts`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| CHANNEL_NOT_FOUND | 404 | `POST /videos` by a user without a channel |
| VIDEO_NOT_FOUND | 404 | Unknown video id (owner endpoints) or unknown / non-`ready` slug (stream, download) |
| VIDEO_ACCESS_DENIED | 403 | Owner endpoint called for a video of another user's channel |
| VIDEO_UPLOAD_NOT_IN_PROGRESS | 409 | `upload-parts` / `upload-completion` when `status ≠ draft` |
| INVALID_PART_NUMBER | 400 | `upload-parts` with a part number greater than `partCount` |
| UPLOAD_INCOMPLETE | 400 | Storage rejects `CompleteMultipartUpload` (invalid/missing parts or ETags) |
| UPLOAD_SIZE_MISMATCH | 400 | Completed object size ≠ declared `fileSize` or > 10 GiB (object deleted, video → `failed`) |

### Events/Messages

#### video-processing / process-video

Queue `video-processing` (BullMQ on Redis, per `phase-03-videos/TD-01`); job name `process-video`.

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId = videoId` (duplicate completions do not enqueue twice), `attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }` (per `phase-03-videos/TD-08`: "3 attempts, exponential backoff"; the 1000 ms base delay is the BullMQ documented example in `library-refs.md → bullmq`).
**Producer:** `VideosService.completeUpload` in the API process, after the `processing` status is committed (per `phase-03-videos/TD-08`). If `queue.add` throws, the status is reverted to `draft` in the same request and the error is propagated (500).
**Consumer:** `VideoProcessingProcessor` (`@Processor('video-processing')`, `WorkerHost`) in the `video-worker` container (per `phase-03-videos/TD-04`), delegating to `VideoProcessingService`:
1. Load the video; skip (complete without changes) when it does not exist or `status ≠ processing` (idempotency).
2. Presign an **internal** `GetObject` URL for `storage_key`; run `ffprobe` (JSON) → `durationSeconds` + metadata (per `phase-03-videos/TD-05`).
3. Run `ffmpeg -ss <10% of duration> -i <url> -frames:v 1` scaled to max width 1280 → JPEG buffer → `PutObject` at `videos/{id}/thumbnail.jpg`.
4. Persist `duration_seconds`, `metadata`, `thumbnail_key`, `status = ready`.
**Failure:** probe/thumbnail errors are thrown; BullMQ retries. On the **final attempt** (`job.attemptsMade + 1 >= job.opts.attempts`) the processor sets `status = failed` + `failure_reason` before rethrowing. A file that `ffprobe` cannot parse as video (no video stream) raises `UnrecoverableError` → `failed` immediately without retries.
**Trigger:** `POST /videos/:id/upload-completion` succeeded.
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-01`); consumer is idempotent via the status guard and deterministic storage keys.

---

<!-- phase-a-complete -->

## Dependency Map

```
SI-03.1 (root)
└── SI-03.2 — depends on SI-03.1 (minio/redis must exist to receive hosts and credentials)
    └── SI-03.3 — depends on SI-03.2 (storageConfig feeds the S3 clients)
        ├── SI-03.6 — depends on SI-03.3 + SI-03.4 + SI-03.5 (multipart creation, Video entity, slug/exceptions)
        │   └── SI-03.7 — depends on SI-03.6 (draft with upload_id)
        │       └── SI-03.8 — depends on SI-03.7 + SI-03.2 (parts uploaded; queueConfig)
        │           └── SI-03.10 — depends on SI-03.8 + SI-03.9 (job published; FfmpegService)
        │               └── SI-03.12 — depends on SI-03.10 + SI-03.11 (all code delivered)
        ├── SI-03.9 — depends on SI-03.1 + SI-03.3 (FFmpeg in image; internal presigned URL)
        └── SI-03.11 — depends on SI-03.6 + SI-03.3 (controller/service; public presign)
SI-03.4 (root, independent — only Phase 02 Channel)
SI-03.5 (root, independent)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, Redis, MinIO e FFmpeg no ambiente
- [ ] SI-03.2 — Namespaces de configuração de storage e fila
- [ ] SI-03.3 — Módulo de storage (S3/MinIO)
- [ ] SI-03.4 — Entidade Video e migration CreateVideos
- [ ] SI-03.5 — Geração de slug e exceções de domínio de vídeos
- [ ] SI-03.6 — Pré-cadastro do vídeo como rascunho (POST /videos)
- [ ] SI-03.7 — Assinatura sob demanda das URLs de partes (POST /videos/:id/upload-parts)
- [ ] SI-03.8 — Conclusão do upload e enfileiramento do processamento (POST /videos/:id/upload-completion)
- [ ] SI-03.9 — Extração de metadados e thumbnail com FFmpeg
- [ ] SI-03.10 — Video worker: consumo da fila e transição para ready/failed
- [ ] SI-03.11 — Streaming e download (GET /videos/:slug/stream e /download)
- [ ] SI-03.12 — Contrato OpenAPI e documentação do módulo de vídeos

**Full test suites:**

- [ ] Backend tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
