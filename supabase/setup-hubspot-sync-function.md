# RFQ to HubSpot: setup

Submitted RFQs become HubSpot tickets, one per RFQ number. Start in the sandbox. In test mode the function refuses to write to a live account.

1. **Service key.** In the HubSpot sandbox: Development, Keys, Service keys. Scopes: tickets read and write, contacts read and write, companies read, owners read, files, and ticket property (schema) read and write.
2. **SQL.** Run `migration-sales-rfq-hubspot.sql` in the Supabase SQL editor.
3. **Secrets.** In Supabase, Edge Functions, Secrets:

   | Name | Value |
   | --- | --- |
   | `HUBSPOT_SERVICE_KEY` | the key from step 1 |
   | `HUBSPOT_MODE` | `test` for the sandbox, `live` later, `off` to stop |
   | `HUBSPOT_CRON_SECRET` | a long random value |
   | `HUBSPOT_PIPELINE_ID`, `HUBSPOT_STAGE_ID` | where new tickets start. Blank uses the first pipeline in test. Live needs both. |
   | `HUBSPOT_PORTAL_ID` | live only: the account the key must belong to |
   | `HUBSPOT_TEAM_ID` | optional: set on new tickets for reports that filter by team |

4. **Deploy.** `npx supabase functions deploy hubspot-sync --no-verify-jwt`. The flag is needed because the schedule has no login. The function checks every caller itself.
5. **Properties.** In the job board: RFQ setup, HubSpot, Check connection, then add the missing properties.
6. **Try it.** Submit a test RFQ and look at the HubSpot card on its Job tab.
7. **Schedule.** Run `schedule-hubspot-sync.sql`.

What it will not do: create or edit HubSpot companies, change an existing contact, move a ticket's stage, replace a NetSuite estimate, amount, or outcome typed in HubSpot, delete anything, or edit an RFQ. RFQs submitted before setup are only sent when someone presses Send to HubSpot or changes them.
