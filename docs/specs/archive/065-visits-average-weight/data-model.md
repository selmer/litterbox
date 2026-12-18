# Data model

The feature consumes existing data. The persistence model and API schema are unchanged.

| Existing entity | Relevant fields |
|---|---|
| VisitSummaryBucketOut | `bucket`, `bucket_start`, `bucket_end`, `visit_count`, `average_visits_per_day`, `cats`, `unidentified_visit_count`, `latest_visit_at` |
| VisitSummaryCatOut | `cat_id`, `cat_name`, `visit_count`, `average_weight_kg` |
| Visit | `cat_id`, `started_at`, `weight_kg`, `weight_confidence` |

`average_weight_kg` is nullable and represents the arithmetic mean of non-null readings whose confidence is not `ignored`, grouped by cat and bucket. The UI converts the value to whole grams for consistency with the details list. Only identified cat values are displayed as average cat weights. Null values display a dash. An unknown cat ID never receives an identified cat label. Multiple cat averages are rendered individually. All daily, weekly and monthly boundaries and filtering remain server-owned.
