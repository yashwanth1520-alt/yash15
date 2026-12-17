-- Allow same mobile & email across different roles, and add platform_fee + admin_upi_id on orders
USE retailbridge;

ALTER TABLE users
  DROP INDEX mobile,
  ADD UNIQUE KEY uq_users_mobile_role (mobile, role);

ALTER TABLE orders
  ADD COLUMN platform_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00 AFTER delivery_charge,
  ADD COLUMN admin_upi_id VARCHAR(120) NULL AFTER platform_fee;
