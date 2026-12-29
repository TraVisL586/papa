CREATE INDEX app_background_runs_pending_queue_job
  ON app_background_runs (queue_name, queue_job_id)
  WHERE state IN ('queued', 'running') AND queue_job_id IS NOT NULL;
