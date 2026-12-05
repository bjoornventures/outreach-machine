-- 19 Nov 2026: the client signs the agreement in eSignatures instead of typing their name in the portal (Adam: the signed
-- copy must reach both of us). This holds the open contract: { contractId, templateId, signUrl, hash, html, startedAt }.
-- When eSignatures reports it signed, the row's signed_at / signature / agreement_html are set as before and this stays as the record.
alter table client_onboarding add column if not exists esign jsonb;
