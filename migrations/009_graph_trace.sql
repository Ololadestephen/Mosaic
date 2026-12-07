ALTER TABLE analysis_runs
  ADD COLUMN graph_trace jsonb,
  ADD COLUMN graph_coverage jsonb,
  ADD COLUMN graph_coverage_fingerprint text;
