---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-18T17:10:09-0300"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-21T16:06:00-0300"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-18T17:10:09-0300"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-02-auth/context.md: "2026-12-18T17:10:09-0300"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-18T17:10:09-0300"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-18T17:10:09-0300"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified in project-plan.md._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** _None explicitly named in the Phase 03 section of project-plan.md._

**Deferred subprojects:** _None declared in project-plan.md._

**Sequencing notes:** Depende de: Fase 01, Fase 02.

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** (Depende de: Fase 02, Fase 03) Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Message Queue Technology | decided | A (BullMQ on Redis) | bullmq, @nestjs/bullmq, ioredis |
| phase-03-videos/TD-02 | phase | Backend | Upload Strategy for Files up to 10GB | decided | A (Presigned S3 multipart, direct to storage) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-03 | phase | Backend | Object Storage Client, Key Layout and Endpoints | decided | A (AWS SDK v3, single private bucket, internal + public endpoints) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-04 | phase | Backend | Video Worker Runtime | decided | A (Same codebase, separate entrypoint and container) | — |
| phase-03-videos/TD-05 | phase | Backend | Metadata Extraction and Thumbnail Generation | decided | A (System ffprobe/ffmpeg via execFile over presigned URL) | — |
| phase-03-videos/TD-06 | phase | Backend | Unique Video URL Strategy | decided | A (Random base62 11-char slug + unique index + retry) | — |
| phase-03-videos/TD-07 | phase | Backend | Streaming and Download Delivery | decided | A (302 redirect to short-lived presigned GET URL) | — |
| phase-03-videos/TD-08 | phase | Backend | Video Status Lifecycle and Processing Failure Handling | decided | A (draft → processing → ready/failed, completion-triggered, retries then failed) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-08 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** it is the queue NestJS documents officially, gives retries/backoff/job-id idempotency without custom plumbing, and keeps heavy job churn out of the PostgreSQL instance that already holds users/channels/videos; the cost is one Redis container (with AOF on), which is exactly the "Message Queue" container the architecture already reserves. Option B is attractive to avoid Redis but its backend is still incomplete in v6.
**Libraries:** bullmq, @nestjs/bullmq, ioredis

### phase-03-videos/TD-02

**Recommendation:** it is the only option where the API never carries video bytes, it resumes per part, and it uses the storage's native protocol on both MinIO and S3. Parameters to fix with it: maximum file size `10 GiB` (10,737,418,240 bytes) validated at pre-registration; fixed part size `100 MiB` (≤ 103 parts for 10 GiB, well inside the 10,000-part / 5 MiB-minimum S3 limits); presigned part URLs signed on demand with a 1-hour expiry so a resumed upload asks for fresh URLs.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### phase-03-videos/TD-03

**Recommendation:** the AWS SDK is the only client that is correct for both MinIO (dev) and S3 (prod) without code changes, a single private bucket with `videos/{videoId}/…` prefixes keeps storage growth and cleanup per video simple, and the internal/public endpoint split is the minimal way to honor the Compose-service-name rule while giving clients signed URLs they can reach.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### phase-03-videos/TD-04

**Recommendation:** the worker shares the `Video` entity, config schema and storage service with the API, so a second entrypoint in the same codebase avoids duplicated domain code while still running as its own container with FFmpeg, as the architecture prescribes.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** only the header and one frame are needed, so reading via range requests avoids moving 10GB, and calling the binaries directly avoids adopting a deprecated wrapper. Parameters: thumbnail taken at 10% of the duration (avoids black intro frames, falls back to `0s` when duration is unknown), JPEG scaled to max width 1280; persisted metadata: `durationSeconds` plus `width`, `height`, `videoCodec`, `audioCodec`, `formatName`, `bitRate`, `sizeBytes`.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** gives the short, non-enumerable identifier the project plan asks for without a dependency, and reuses the unique-constraint + retry pattern already established for channel nicknames.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** progressive playback over range requests satisfies "sem necessidade de download completo" with the storage doing the byte serving, as the C4 diagram prescribes, while the API keeps the access decision. Parameters: presigned playback/download URLs valid for 6 hours; both endpoints are public (`@Public()`) and resolve only videos in status `ready` (others answer `404`); visibility gating is added in Phase 04.
**Libraries:** —

**Revisions:**
- 2026-12-21 — Backend contract kept as `302` + `Location`; consumption under the inherited strict-BFF model (`next-frontend-config-base/TD-03`) clarified: the Next.js Route Handler calls the stream/download endpoints with `redirect: 'manual'` and relays the `Location` header to the browser, so video bytes never flow through the BFF or the API. Rationale: resolves ICC-1 (phase-03-videos validation) without changing this phase's backend; the relay is implemented by the frontend phase that adds the player/download button (Phases 04/05).

### phase-03-videos/TD-08

**Recommendation:** the upload-completion call is mandatory in the multipart protocol anyway, so using it as the trigger keeps dev and prod identical, and queue retries with a terminal `failed` state (with reason) give automatic recovery from transient errors while keeping failures observable in the database.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern. (3) **Compatibility with Next.js 16 / React 19.** Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive.

**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** (1) Defense in depth on the cookie content — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection. (2) Single cookie to manage simplifies logout. (3) Room to carry minimal user metadata (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome without a per-render `/auth/me` round-trip. Option C is rejected.

**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A. Option C's pre-emptive timer is rejected.

**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** (1) Decoupled from TD-05. (2) Aligned with shadcn's canonical form primitive. (3) Zod-first developer ergonomics match the rest of the FE foundation. Options B and C rejected.

**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** (1) Strict-BFF alignment — `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface. (2) Test scaffold already exists. (3) Single mutation surface — Phase 02 sets the precedent for Phases 03–07.

**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** (1) No first-render flicker, no round-trip — the session is delivered in the same response as the page HTML. (2) No new BFF endpoint. Option B rejected for double-read-and-flicker; Option C dominated.

**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** (1) First-paint-correct. (2) Single integration pattern across both flows. (3) Email-prefetch behavior is solved at the backend's idempotent-confirmation level.

**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** **Option A (`@nestjs/swagger`)** — é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo.

**Libraries:** @nestjs/swagger

**Revisions:**
- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`).

### openapi-docs-nestjs/TD-02

**Recommendation:** **Option C (Ambos)** — runtime Swagger UI + `openapi.json` exportado via npm script; fundação correta para futura integração FE (codegen offline) sem perder a UI interativa.

**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** **Option B (Apenas em dev/staging)** — Swagger UI exposta só em dev/staging via env flag; o `openapi.json` commitado cumpre o papel de spec consultável fora da UI.

**Libraries:** —

### next-frontend-config-base/TD-01

**Recommendation:** **Option A (Zod 4)** — typed `env` object no FE; backend parity with Joi is not load-bearing (env schemas are not shared FE↔BE).

**Libraries:** zod

### next-frontend-config-base/TD-02

**Recommendation:** **Option A (`@t3-oss/env-nextjs`)** — type-level NEXT_PUBLIC_ prefix enforcement, runtime Proxy-based leak detection, single-file consumer ergonomics.

**Libraries:** @t3-oss/env-nextjs

### next-frontend-config-base/TD-03

**Recommendation:** **Option A (Strict BFF — single server-only `API_URL`)**. Route Handlers are the only NestJS caller; BFF tests stub `fetch` via MSW. Eliminates CORS, eliminates public exposure of the backend URL. Adding a public key later is a non-breaking change, while removing one is breaking.

**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options with `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped; BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — reset-password destination screen absent from Figma. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | umbrella bullet deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

_(from `testing-guide-nestjs-project` — Feature Implementation Checklist)_

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — no unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Exception Filter | Unit + E2E |

External-system strategies (`references/external-systems.md`): PostgreSQL — real (Docker `db`); Object Storage — **local filesystem adapter** in dev/tests, S3 in production; Message Queue — real broker in Docker (BullMQ/Redis example with `BullModule.registerQueue({ name: 'video-processing' })`).
