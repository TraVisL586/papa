# PA1 Tokens, Typography & Contrast

Authoritative visual foundations synced with `src/frontend/src/styles/papa-tokens.css` and [DESIGN.md](../../../../DESIGN.md).

---

## 1. Light & Dark Theme Palette (WCAG 2.1 AA)

Theme selection resolves via `[data-theme="light"]`, `[data-theme="dark"]` (persisted in `localStorage['papa-theme']`), and `@media (prefers-color-scheme: dark)` when unset.

| Token | CSS Variable | Light | Dark | Role |
| :--- | :--- | :--- | :--- | :--- |
| Background | `--bg` | `#F7F5F0` | `#101312` | App canvas |
| Surface | `--surface` | `#EFECE4` | `#171B19` | Pulse strip, chrome bars, L1 footers, quiet rails |
| Card | `--card` | `#FFFFFF` | `#1E2421` | Opaque cards, Duet panes, modals |
| Border | `--border` | `#D9D4C8` | `#2F3833` | `1px` crisp hairline border & dividers |
| Primary Ink | `--ink-primary` | `#161A18` | `#F3F1EB` | Titles, body text, amounts |
| Muted Ink | `--ink-muted` | `#555E59` | `#A3ADA7` | Timestamps, secondary copy, metadata |
| Primary | `--primary` | `#0E6B52` | `#34D399` | Primary CTA, calm Ambient Dot, L2 emerald rail |
| On Primary | `--on-primary` | `#FFFFFF` | `#06281E` | Text/icons on solid `--primary` |
| Accent | `--accent` | `#B45309` | `#F59E0B` | Attention Ambient Dot, L1 highlight |
| On Accent | `--on-accent` | `#FFFFFF` | `#1F1302` | Text/icons on solid `--accent` |
| Danger | `--danger` | `#B91C1C` | `#F87171` | Urgent Ambient Dot, L3 guardrail, destructive CTA |
| On Danger | `--on-danger` | `#FFFFFF` | `#2B0707` | Text/icons on solid `--danger` |

### Verified Contrast Ratios

- **Light:** `--ink-primary` on `--bg` `15.9:1` / `--card` `17.4:1`; `--ink-muted` on `--bg` `6.1:1` / `--card` `6.7:1`; `--on-primary` on `--primary` `6.5:1`; `--on-accent` on `--accent` `5.0:1`; `--on-danger` on `--danger` `6.5:1`.
- **Dark:** `--ink-primary` on `--bg` `16.4:1` / `--card` `13.9:1`; `--ink-muted` on `--bg` `8.0:1` / `--card` `6.8:1`; `--on-primary` on `--primary` `10.1:1`; `--on-accent` on `--accent` `9.2:1`; `--on-danger` on `--danger` `7.1:1`.

---

## 2. Self-Hosted Typography

Import exclusively via `@fontsource*` in `src/frontend/src/main.tsx` (never external `<link>` CDN tags):

- **Editorial Display:** `@fontsource-variable/newsreader` (`'Newsreader Variable', Georgia, serif`) — Living Briefing headlines, page greetings, hero headings.
- **UI & Vietnamese Body:** `@fontsource/be-vietnam-pro` (`400`, `500`, `600`, `700`) — all interactive UI, copy, widgets, forms.
- **Data & Numerals:** `@fontsource-variable/jetbrains-mono` (`'JetBrains Mono Variable', monospace`) — always pair numeric values, VND currency, Pulse Strip counts, Undo countdowns, and reference codes with `font-variant-numeric: tabular-nums`.

---

## 3. Spacing, Radius & Motion

- **Grid:** `4px / 8px` base scale; minimum mobile touch target `44×44px`.
- **Radius:**
  - `--radius-card`: `18px` (cards, Duet panes, modals)
  - `--radius-inner`: `12px` (inputs, sub-tiles, table frames)
  - `--radius-pill`: `9999px` (buttons, tabs, chips, Ambient Signal Dot, Toast)
- **Motion:** `160–220ms cubic-bezier(0.22, 1, 0.36, 1)`. Honor `@media (prefers-reduced-motion: reduce)` by disabling transforms and pulse animations.
- **Domain Accents:** Keep finance inflow emerald (`--primary`) and outflow crimson (`--danger`) always paired with `+`/`−` signs and text labels (`Thu`/`Chi`, `Pending`). Never encode meaning by color alone.
