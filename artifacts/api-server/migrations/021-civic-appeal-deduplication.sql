CREATE UNIQUE INDEX IF NOT EXISTS political_capital_appeal_open_ledger
  ON political_capital_appeals(user_id,ledger_id)
  WHERE ledger_id IS NOT NULL AND status IN ('open','reviewing');
CREATE UNIQUE INDEX IF NOT EXISTS political_capital_appeal_open_contribution
  ON political_capital_appeals(user_id,contribution_id)
  WHERE contribution_id IS NOT NULL AND status IN ('open','reviewing');

INSERT INTO platform_migrations(id) VALUES('021-civic-appeal-deduplication') ON CONFLICT DO NOTHING;
