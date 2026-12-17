ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_gateway VARCHAR(40) NULL AFTER payment_status,
  ADD COLUMN IF NOT EXISTS razorpay_order_id VARCHAR(120) NULL AFTER payment_gateway,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id VARCHAR(120) NULL AFTER razorpay_order_id,
  ADD COLUMN IF NOT EXISTS razorpay_signature VARCHAR(255) NULL AFTER razorpay_payment_id;
