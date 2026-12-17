ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS wholesaler_paid BOOLEAN NOT NULL DEFAULT FALSE AFTER payment_status,
  ADD COLUMN IF NOT EXISTS wholesaler_paid_at DATETIME NULL AFTER wholesaler_paid,
  ADD COLUMN IF NOT EXISTS wholesaler_payout_ref VARCHAR(120) NULL AFTER wholesaler_paid_at;
