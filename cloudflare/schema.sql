CREATE TABLE IF NOT EXISTS payment_methods (
  method TEXT PRIMARY KEY CHECK(method IN ('bkash','nagad','rocket')),
  account_number TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT 'personal' CHECK(account_type IN ('personal','merchant')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  CHECK(enabled=0 OR length(account_number)>0)
);
INSERT OR IGNORE INTO payment_methods(method) VALUES ('bkash'),('nagad'),('rocket');
