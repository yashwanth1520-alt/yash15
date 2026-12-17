-- Add wholesaler UPI ID, online/offline toggle, and product soft-delete support
USE retailbridge;

ALTER TABLE users
  ADD COLUMN upi_id VARCHAR(120) NULL AFTER longitude,
  ADD COLUMN is_online BOOLEAN NOT NULL DEFAULT TRUE AFTER upi_id;

ALTER TABLE products
  ADD COLUMN is_deleted BOOLEAN NOT NULL DEFAULT FALSE AFTER is_active;
