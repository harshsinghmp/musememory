# Archived Documents

This directory holds historical documentation that no longer describes the active `v4.1.0` Pure Blood surface. Keeping it here preserves the evidence trail without leaving stale guidance in the active docs tree.

## Archived groups

- **`launch/`**: earlier launch packs, including the `v3.4.7` launch assets and copy. Paths inside point at the retired Astro workspace.
- **`legacy-typescript/`**: implementation notes written against the legacy TypeScript/Bun codebase (`src/`): architecture notes, security enclave and red-team notes, crypto inventory, native-core notes, the TypeScript 7 migration log, LLM adapter design, information-flow classification, retrieval sidecar scoring, expiry/decay, failure attribution, graph/provenance, ingestion curation, living architecture, quality telemetry, retrieval limits/ranking, temporal contradiction, and the legacy showreel recording script.
- **`evidence/`**: dated November 2026 dogfood and outcome studies from the pre-Blood line. They are historical evidence, not current product claims.

## What remains active

Current guides live one level up in [`docs/`](../):

- [`agent-reference.md`](../agent-reference.md): exact `v4.1.0` contract.
- [`user-guide.md`](../user-guide.md): daily workflow.
- [`concepts.md`](../concepts.md): storage, lifecycle, recall, hot cache, trust gates.
- [`benchmarks.md`](../benchmarks.md): current Pure Blood numbers plus the legacy retrieval baseline.
- [`design-guide.md`](../design-guide.md) and [`brand.md`](../brand.md): visual system and naming.
- [`team-getting-started.md`](../team-getting-started.md): shared stores and HTTP setup.
- [`roadmap.md`](../roadmap.md): active direction.
- [`daemon-and-observability.md`](../daemon-and-observability.md): Studio observability and operations.

The canonical release history stays in [`../../CHANGELOG.md`](../../CHANGELOG.md), and the Pure Blood port record stays in [`../../blood/README.md`](../../blood/README.md).
