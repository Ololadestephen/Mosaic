ALTER TABLE analysis_runs
  ADD COLUMN graph_raw_responses jsonb
  CHECK (octet_length(graph_raw_responses::text) <= 2000000);
