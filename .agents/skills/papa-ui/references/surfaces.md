# PA1 Tactile Paper Surfaces & Hairline Elevation

PAPA rejects heavy glassmorphism and nested `backdrop-filter` blur stacks. Surfaces feel like crisp, layered archival paper with deterministic contrast in both Light and Dark modes.

---

## 1. Surface Hierarchy

| Level | Surface | Styling | Use For |
| :--- | :--- | :--- | :--- |
| **0 — Canvas** | `--bg` | Flat solid ivory (`#F7F5F0`) or deep slate (`#101312`) | Viewport background behind shell and Duet panes |
| **1 — Structural Well** | `--surface` | Flat fill + `1px solid var(--border)` | Pulse Strip, L1 action footers, composer wells, table headers, quiet drawers |
| **2 — Tactile Card** | `--card` | Opaque fill + `1px solid var(--border)` + subtle ambient shadow | GenUI `WidgetEnvelope`, Decision Queue cards, Duet Right Canvas, chat assistant turns |
| **3 — Elevated Overlay** | `--card` | Opaque fill + `1px solid var(--border)` + focused drop shadow | Popovers (Ambient Dot, `⌘K` Command Bar), native `<dialog>` modals, Undo Toast |

```css
/* Light mode card elevation */
background: var(--card);
border: 1px solid var(--border);
border-radius: var(--radius-card);
box-shadow:
  0 1px 2px rgba(22, 26, 24, 0.05),
  0 8px 24px -12px rgba(22, 26, 24, 0.08);
```

---

## 2. Hard Rules

- **Zero nested card blur:** Do not apply `backdrop-filter` to cards, widgets, nested tiles, or list rows. An optional single subtle backdrop scrim may appear strictly behind top-level modal overlays.
- **Crisp hairline dividers:** Separate rows and footers with `1px solid var(--border)` instead of heavy shadows or nested boxes.
- **4px Semantic Rail (Widgets & Decisions):** Apply `border-left: 4px solid <semantic-color>` on `WidgetEnvelope` and Decision Queue cards:
  - Calm / reference: `--border`
  - Auto-acted L2: `--primary` (Living Emerald)
  - Attention / prepared L1: `--accent` (Warm Amber)
  - Urgent / hard-locked L3: `--danger` (Crimson)
- **No horizontal scroll:** Keep dense data tables inside `overflow-x: auto` frames using `--radius-inner` so mobile layouts never overflow the viewport.
