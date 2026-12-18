# Research

## Metric selection

- Decision: daily average weight replaces daily average duration. Weekly/monthly retain average visits per day and add average weight.
- Rationale: duration provides limited aggregate insight for this operator. Frequency is meaningful across multiple days. Weight is meaningful at the individual-cat level in every period.
- Alternatives considered: hiding weight for All mode removes useful information and changes the layout; combining weights across cats obscures their individual trends. One column with separately labelled weights preserves continuity.

## Source and calculation

- Decision: reuse `summary.cats[].average_weight_kg` as computed in `app/routers/visits.py` and declared in `app/schemas.py`. Use the mean of valid, non-ignored readings within the bucket; the existing value is rounded to three decimal places in kg and displayed in grams as in the detailed Visits list.
- Rationale: the existing response is already per cat and supports day/week/month, including the selected-cat filter. No additional request or client-side averaging is necessary. Weekly/monthly visit frequency retains the elapsed-day rule documented in archived specification 050.
- Alternatives considered: a new bucket-wide weight field would mix cats; reconstructing the weight from detailed history would duplicate server aggregation and add requests.

## Responsive layout

- Decision: use a fixed-position weight column and named weight values for All mode; maintain equivalent labelled metrics in mobile cards.
- Rationale: `Visits.jsx` currently has separate responsive table/card layouts and `App.css` controls six fixed column widths. Adjust the widths for the additional weekly/monthly metric and allow names and weights to wrap within the column.
- Alternatives considered: one column per cat makes column count dependent on the filter and number of cats. Rendering weight beside each existing cat count is compact, but makes the requested metric less easy to scan down a history table.
