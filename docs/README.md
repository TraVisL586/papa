# PAPA Documentation Index

Central reference for PAPA's architecture, domain specifications, Generative UI contracts, MCP tool standards, and examples.

For product overview, quickstart, environment variables, and Interactive Demo Mode, start with the root [README.md](../README.md).

## Start Here

| Need | Document |
| --- | --- |
| Product scope, permissions, data provenance & behavior | [CONTEXT-SAN-PHAM.md](CONTEXT-SAN-PHAM.md) |
| Implementation contract, API/worker lifecycle & Git flow | [SPEC-TRIEN-KHAI.md](SPEC-TRIEN-KHAI.md) |
| Multi-agent topology, Agent Home structure & source layout | [architecture/agent-home-design.md](architecture/agent-home-design.md) |
| Agentic harness runtime, tool loops & guardrails | [architecture/agentic-harness.md](architecture/agentic-harness.md) |
| Desktop OS companion, WinRT notifications & packaging | [architecture/desktop-os-architecture.md](architecture/desktop-os-architecture.md) |
| Visual design system (**PA1 Atelier Ivory & Living Emerald**) | [../DESIGN.md](../DESIGN.md) · [../.agents/skills/papa-ui/SKILL.md](../.agents/skills/papa-ui/SKILL.md) |
| Contributor & AI agent engineering guardrails | [../AGENTS.md](../AGENTS.md) · [../.agents/skills/papa-root-cause/SKILL.md](../.agents/skills/papa-root-cause/SKILL.md) |

## Generative UI & Tooling Contracts

| Topic | Document |
| --- | --- |
| Generative UI Envelope, Registry & NDJSON/Worker contract | [CONTRACT-GENERATIVE-UI.md](CONTRACT-GENERATIVE-UI.md) |
| 4-step guide for adding a GenUI widget | [SKILL-GENUI-WIDGET.md](SKILL-GENUI-WIDGET.md) |
| MCP tool design standards | [QUY-CHUAN-MCP-TOOLS.md](QUY-CHUAN-MCP-TOOLS.md) |
| GenUI JSON payload examples | [01-workshop-checkout-with-budget.json](examples/generative-ui/01-workshop-checkout-with-budget.json) · [02-workshop-proactive-schedule-conflict.json](examples/generative-ui/02-workshop-proactive-schedule-conflict.json) · [03-shopping-abby-cart-spend-check.json](examples/generative-ui/03-shopping-abby-cart-spend-check.json) · [04-personal-appointment-ride-sim.json](examples/generative-ui/04-personal-appointment-ride-sim.json) |

## Domain Specifications

| Domain | Document |
| --- | --- |
| Finance subagent & sandbox wallet spec | [SPEC-AGENT-TAI-CHINH.md](SPEC-AGENT-TAI-CHINH.md) · [SPEC-FINANCE-AGENT-HOME.md](SPEC-FINANCE-AGENT-HOME.md) · [SPEC-FINANCE-DATA-STUDIO.md](SPEC-FINANCE-DATA-STUDIO.md) · [SPEC-FINANCE-GENUI.md](SPEC-FINANCE-GENUI.md) · [SPEC-FINANCE-HISTORY-ADAPTIVE.md](SPEC-FINANCE-HISTORY-ADAPTIVE.md) |
| Personal domain & Chat Home integration | [CA-NHAN-CHAT-HOME.md](CA-NHAN-CHAT-HOME.md) |
| Personal user-flow states, workflow, guardrails & test plan | [ca-nhan-user-flow/README.md](ca-nhan-user-flow/README.md) |
| Android Web Push setup | [TRIEN-KHAI-PUSH-ANDROID.md](TRIEN-KHAI-PUSH-ANDROID.md) |

## Technical References

| Topic | Document |
| --- | --- |
| PostgreSQL schema & SQL migration workflow | [tham-chieu/DB-VA-MIGRATION.md](tham-chieu/DB-VA-MIGRATION.md) |
| Agentic harness open-source comparison | [tham-chieu/REVIEW-DOI-CHIEU-SOURCE-AGENTIC-HARNESS.md](tham-chieu/REVIEW-DOI-CHIEU-SOURCE-AGENTIC-HARNESS.md) |
| Agent Home state management notes | [tham-chieu/NGHIEN-CUU-TRANG-THAI-CHO-AGENT-HOME.md](tham-chieu/NGHIEN-CUU-TRANG-THAI-CHO-AGENT-HOME.md) |
| Shopping cart watch & restock flow diagram | [tham-chieu/SO-DO-D1.md](tham-chieu/SO-DO-D1.md) |

> Note: Keep temporary personal notes inside `.scratch/` locally instead of committing scratch files to the repository.
