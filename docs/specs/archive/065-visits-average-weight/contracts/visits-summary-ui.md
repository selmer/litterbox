# Visits summary UI contract

| Mode | Metrics after total and per-cat visit counts |
|---|---|
| Per day | Average weight |
| Per week | Average visits per day, average weight |
| Per month | Average visits per day, average weight |

Weight is present in all three modes and always precedes Last visit and Actions. Each mode retains its column count, order and width when the cat filter changes. Daily and weekly/monthly may differ by one column because visit frequency is only useful for multi-day periods.

| Filter / data | Weight presentation (illustrative) |
|---|---|
| All, two identified cats | `Cat A: 4200 g`, `Cat B: 5100 g` |
| Selected Cat A | `4200 g` |
| Cat A has no usable weight | `Cat A: —` (All) or `—` (selected) |
| Unidentified-only bucket/filter | `—` |

Use the existing per-cat name/unknown-label conventions. All mode always identifies each cat next to its weight, even if only one cat appears in that bucket. A selected identified cat has a single value without a redundant name. Never include a blended or unidentified weight as a cat average.

The English headings are `Average weight` and `Average visits/day`. Dutch equivalents are `Gemiddeld gewicht` and `Gemiddeld aantal bezoeken/dag`. Mobile cards carry equivalent labels and values without horizontal scroll. Individual visits retain their existing duration and weight display, correction and deletion actions.
