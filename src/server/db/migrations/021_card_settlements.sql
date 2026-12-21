-- Bank lines that pay a credit card bill ("חיוב מ-ישראכרט") repeat spending
-- the card account already lists row by row. The matcher in
-- src/server/lib/card-settlements.ts links such a line to the card statement
-- it pays and hides it from totals.
--
-- settlement_status:
--   'matched'   amount equals a synced card statement; row hidden once
--   'suspected' looks like a card bill but no synced statement matches
-- A 'matched' row is never re-hidden, so a user who shows it again wins.
ALTER TABLE transactions ADD COLUMN settlement_status TEXT
  CHECK(settlement_status IN ('matched','suspected'));
ALTER TABLE transactions ADD COLUMN settlement_card_provider TEXT;
ALTER TABLE transactions ADD COLUMN settlement_card_account TEXT;
ALTER TABLE transactions ADD COLUMN settlement_statement_date TEXT;
ALTER TABLE transactions ADD COLUMN settlement_charge_count INTEGER;

CREATE INDEX idx_transactions_workspace_settlement
  ON transactions(workspace_id, settlement_status);
