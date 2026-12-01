-- 'gemini' and 'openrouter' remain allowed only so existing history rows stay valid; no code writes them.
ALTER TABLE analysis_runs
  DROP CONSTRAINT gemini_validation_required,
  DROP CONSTRAINT analysis_runs_provider_check,
  ALTER COLUMN provider DROP DEFAULT,
  ADD CONSTRAINT analysis_runs_provider_check
    CHECK (provider IN ('gemini', 'openrouter', 'serv', 'serv-graph'));
