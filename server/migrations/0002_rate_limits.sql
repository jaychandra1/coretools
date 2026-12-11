-- Rate limits as atomic counters: one row per key per fixed window. A hit
-- is one INSERT … ON CONFLICT DO UPDATE, which Postgres serializes on the
-- row, so parallel requests can't all slip under the limit the way a
-- count-then-insert check lets them.
create table rate_limits (
  key text not null check (length(key) <= 400),
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);

create index rate_limits_window_idx on rate_limits (window_start);
