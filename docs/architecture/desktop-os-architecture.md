# Desktop & Cross-Platform OS Architecture Evaluation

## Problem Statement

PAPA v2 runs as a local-first web workspace (Fastify 5 + React 19 + PostgreSQL 17). To gain **Skydive-style OS awareness** (understanding the active window, reading accessibility UI trees, copying drafts, sending native desktop notifications, and querying local context tools like Screenpipe or ActivityWatch) without rewriting the entire codebase, we evaluated three deployment architectures.

## Architectural Options Compared

| Dimension | Option A: Hybrid Web + Local OS Companion MCP (**Recommended Now**) | Option B: Tauri 2 Shell + Node Sidecar | Option C: Electron Desktop App |
| --- | --- | --- | --- |
| **Installer / Binary Size** | `0 MB` extra (uses existing browser + `packages/papa-os-companion/` ~15 KB JS) | ~5–15 MB shell + ~90 MB Node sidecar (or system Node) | ~120–220 MB bundled Chromium + Node |
| **Idle RAM (1 window)** | Browser tab (~80–120 MB) + Companion MCP (~40–60 MB on demand) | ~60–110 MB (WebView2 + Rust shell) | ~200–420 MB (dedicated Chromium + V8 + Node) |
| **Cold Startup** | Instant web load; Companion spawns on demand over `stdio` | ~250–500 ms (OS WebView2) | ~1.5–4.0 s |
| **OS Integration Depth** | Active window, Windows UIA tree, clipboard, notifications, Screenpipe/ActivityWatch/DesktopCommander MCP | Same + global hotkey (`Ctrl+Space`), system tray, always-on-top overlay | Same + guaranteed identical Chromium rendering across OSes |
| **Cross-Platform Parity** | Runs on Windows/macOS/Linux; UIA adapter swaps per OS (`UIAutomation` / macOS `AXUIElement` / AT-SPI) | Windows, macOS, Linux (+ iOS/Android v2 webview) | Windows, macOS, Linux desktop only |
| **Toolchain Overhead** | Zero new compilers (Node 24 only) | Requires Rust (`rustc`/`cargo`) + MSVC build tools on Windows | Heavy Chromium packaging & code signing |
| **Security & L3 Boundary** | Strict `stdio` allowlist + `IsPassword` auto-redaction + `os_open_target` hard-locked to `L3` | Same + Tauri capability ACLs | Broad Node/Renderer IPC surface requires careful hardening |

## Decision Matrix & Phased Path

1. **Now (Shipped in PAPA v2):** **Option A — Hybrid Web + Local OS Companion MCP (`packages/papa-os-companion/`)**.
   - Delivers real Windows 11 active-window + UI Automation Accessibility Tree awareness (`os_get_active_window`, `os_get_ui_tree`, `os_list_windows`, `os_read_clipboard`, `os_write_clipboard`, `os_send_notification`, and L3-locked `os_open_target`) with zero extra toolchain burden and strict password-control redaction.
   - Pairs natively with open-source ambient context MCPs: **Screenpipe** (continuous local screen OCR & audio memory) and **ActivityWatch** (local app/focus time-tracking).
   - Verified empirically on Windows 11 (`3200x2000`, 7 alternating runs via `scripts/benchmarks/run-v2-benchmarks.mjs`):
     - **Cold PowerShell spawn UIA**: `607.34 ms` median (`558.73–934.60 ms`), `767 B` (`192` est. tokens)
     - **Tuned Persistent PowerShell UIA Host**: **`18.72 ms` median** (`16.38–188.99 ms`, one-time warmup `439.49 ms`) — **`32.4×` faster than cold spawn** and **`15.7×` faster than Python PIL PNG capture** (`294.80 ms` median, `1,449,309 B`, `1,105+` vision tokens; **`99.95%` payload reduction**)
     - **OS Companion `stdio` MCP handshake (`listTools` 7 tools)**: `401.41 ms` (`0` errors)
2. **Next (Optional when Rust toolchain is installed):** **Option B — Tauri 2 Thin Shell**.
   - Wraps the exact existing React 19 PA1 bundle (`dist/frontend`) inside Tauri 2 for a system tray icon, global summon hotkey (`Alt+Space`), and compact always-on-top floating bar — keeping RAM and bundle fractions of Electron.
3. **Avoid for now:** **Option C — Electron** adds 120–220 MB installer weight and ~3–5× higher idle RAM without improving accessibility-tree quality over Option A/B.
