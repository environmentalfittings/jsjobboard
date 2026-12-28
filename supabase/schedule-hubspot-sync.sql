-- Runs hubspot-sync every 15 minutes: sends waiting RFQs and reads stage, owner, estimate, amount, and outcome back.
-- Run once, after the function works from the RFQ page. Turn on pg_cron and pg_net first (Database, Extensions).
-- Before running, save two secrets in Supabase under Project Settings, Vault:
--   hubspot_sync_url          https://<project-ref>.supabase.co/functions/v1/hubspot-sync
--   hubspot_sync_cron_secret  the same value as the HUBSPOT_CRON_SECRET function secret
-- To stop it: select cron.unschedule('hubspot-sync');

select cron.schedule(
  'hubspot-sync',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'hubspot_sync_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'hubspot_sync_cron_secret')
    ),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
