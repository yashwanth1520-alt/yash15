-- Add admin role (max 5 admins enforced in API) and product upload approval workflow
USE retailbridge;

ALTER TABLE users
  MODIFY COLUMN role ENUM('wholesaler','retailer','captain','admin') NOT NULL;

ALTER TABLE password_resets
  MODIFY COLUMN role ENUM('wholesaler','retailer','captain','admin') NOT NULL;

ALTER TABLE products
  ADD COLUMN approval_status ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'APPROVED' AFTER is_deleted,
  ADD COLUMN rejection_reason VARCHAR(255) NULL AFTER approval_status,
  ADD COLUMN reviewed_by INT NULL AFTER rejection_reason,
  ADD COLUMN reviewed_at DATETIME NULL AFTER reviewed_by;
