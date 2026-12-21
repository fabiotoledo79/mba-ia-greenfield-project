---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-21T17:01:37-0300"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-21T16:06:00-0300"
issues:
  - id: IC-1
    status: resolved
    summary: "Testing guide prescribes local-fs storage adapter; TD-02/TD-03 need S3 presign"
    resolved_by: clarification
  - id: AMB-1
    status: resolved
    summary: "Who may stream/download in Phase 03 before Phase 04 visibility exists"
    resolved_by: clarification
  - id: AMB-2
    status: resolved
    summary: "'Rascunho' (Phase 03) vs draft→publication flow (Phase 04) boundary"
    resolved_by: clarification
  - id: AMB-3
    status: resolved
    summary: "Fields the client sends at upload start (title/file metadata) undefined"
    resolved_by: clarification
  - id: DG-1
    status: resolved
    summary: "FFmpeg absent from the container where tests run (Dockerfile.dev)"
    resolved_by: clarification
  - id: OQ-1
    status: resolved
    summary: "TD-01 pending — Message Queue Technology"
    resolved_by: phase-03-videos/TD-01
  - id: OQ-2
    status: resolved
    summary: "TD-02 pending — Upload Strategy for Files up to 10GB"
    resolved_by: phase-03-videos/TD-02
  - id: OQ-3
    status: resolved
    summary: "TD-03 pending — Object Storage Client, Key Layout and Endpoints"
    resolved_by: phase-03-videos/TD-03
  - id: OQ-4
    status: resolved
    summary: "TD-04 pending — Video Worker Runtime"
    resolved_by: phase-03-videos/TD-04
  - id: OQ-5
    status: resolved
    summary: "TD-05 pending — Metadata Extraction and Thumbnail Generation"
    resolved_by: phase-03-videos/TD-05
  - id: OQ-6
    status: resolved
    summary: "TD-06 pending — Unique Video URL Strategy"
    resolved_by: phase-03-videos/TD-06
  - id: OQ-7
    status: resolved
    summary: "TD-07 pending — Streaming and Download Delivery"
    resolved_by: phase-03-videos/TD-07
  - id: OQ-8
    status: resolved
    summary: "TD-08 pending — Video Status Lifecycle and Failure Handling"
    resolved_by: phase-03-videos/TD-08
  - id: ICC-1
    status: resolved
    summary: "TD-07 302 redirect vs inherited strict-BFF (next-frontend-config-base/TD-03)"
    resolved_by: phase-03-videos/TD-07 (revision 2026-12-21)
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **IC-1** _(resolved_by clarification)_ — Testing guide prescribes local-fs storage adapter; TD-02/TD-03 need S3 presign. User chose: integration and e2e tests exercise the **real S3-compatible service (MinIO) from `compose.yaml`**; the testing guide's object-storage strategy (`.claude/skills/testing-guide-nestjs-project/references/external-systems.md`) is updated to match during implementation.
- **AMB-1** _(resolved_by clarification)_ — Who may stream/download in Phase 03. User chose: **anonymous access** (`@Public()`) to videos whose status is `ready`; any other status answers `404`. Visibility gating (público/unlisted) is added by Phase 04.
- **AMB-2** _(resolved_by clarification)_ — "Rascunho" boundary. User chose: Phase 03 owns **only the processing lifecycle** (`status`: `draft → processing → ready | failed`, where `draft` = pre-registered / uploading). Phase 04 adds a separate publication/visibility dimension and does not reuse this enum.
- **AMB-3** _(resolved_by clarification)_ — Pre-registration fields. User chose: client sends **`title` (required) + `fileName`, `fileSize`, `contentType`**; description and category belong to Phase 04.
- **DG-1** _(resolved_by clarification)_ — FFmpeg where tests run. User chose: **FFmpeg installed in the shared dev image** (`Dockerfile.dev`, used by `nestjs-api` and `video-worker`), plus a small committed sample video fixture for integration/e2e tests.
- **OQ-1** _(resolved_by phase-03-videos/TD-01)_ — TD-01 decided: A (BullMQ on Redis).
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — TD-02 decided: A (Presigned S3 multipart, direct to storage).
- **OQ-3** _(resolved_by phase-03-videos/TD-03)_ — TD-03 decided: A (AWS SDK v3, single private bucket, internal + public endpoints).
- **OQ-4** _(resolved_by phase-03-videos/TD-04)_ — TD-04 decided: A (Same codebase, separate entrypoint and container).
- **OQ-5** _(resolved_by phase-03-videos/TD-05)_ — TD-05 decided: A (System ffprobe/ffmpeg via execFile over presigned URL).
- **OQ-6** _(resolved_by phase-03-videos/TD-06)_ — TD-06 decided: A (Random base62 11-char slug + unique index + retry).
- **OQ-7** _(resolved_by phase-03-videos/TD-07)_ — TD-07 decided: A (302 redirect to short-lived presigned GET URL).
- **OQ-8** _(resolved_by phase-03-videos/TD-08)_ — TD-08 decided: A (draft → processing → ready/failed, completion-triggered, retries then failed).
- **ICC-1** _(resolved_by phase-03-videos/TD-07, revision 2026-12-21)_ — TD-07 302 redirect vs inherited strict-BFF. User chose: keep the backend `302` + `Location` contract; the BFF relays the `Location` with `redirect: 'manual'` (frontend Phases 04/05). Recorded as an **Append revision** on TD-07 (same option letter A).
