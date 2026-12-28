---
'@drzl/analyzer': patch
---

Read drizzle-orm 1.0.0-rc.6 schemas correctly. rc.6 stores the text of a `sql` template as a plain string where earlier releases held an array, and the analyzer rendered it as a quoted value, so `age >= 18` came back as `age' >= 18'` and every CHECK constraint was dropped from the generated output. rc.6 also gives SQLite, mssql and Cockroach columns the codec names Postgres and MySQL use, and the `NaN` and infinity answers were keyed on the codec alone: SQLite's `real` refused both infinities, which SQLite stores, and SQLite's and mssql's number-mode `numeric` accepted `NaN`, which SQLite turns into NULL. Those answers are now keyed on the dialect they were measured on. Earlier drizzle releases are unaffected.
