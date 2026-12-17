-- RetailBridge Captain App migration for existing retailbridge databases (MySQL 8+)
USE retailbridge;

ALTER TABLE users
  MODIFY COLUMN role ENUM('wholesaler','retailer','captain') NOT NULL,
  MODIFY COLUMN shop_name VARCHAR(160) NULL,
  MODIFY COLUMN shop_address TEXT NULL,
  ADD COLUMN latitude DECIMAL(10,8) NULL AFTER shop_address,
  ADD COLUMN longitude DECIMAL(11,8) NULL AFTER latitude;

ALTER TABLE addresses
  ADD COLUMN latitude DECIMAL(10,8) NULL AFTER pincode,
  ADD COLUMN longitude DECIMAL(11,8) NULL AFTER latitude;

ALTER TABLE orders
  ADD COLUMN checkout_group_id VARCHAR(40) NULL AFTER order_number;

CREATE INDEX idx_orders_checkout_group ON orders(checkout_group_id);

CREATE TABLE IF NOT EXISTS captain_profiles (
  user_id INT PRIMARY KEY,
  vehicle_type ENUM('bike','scooter','auto','van','mini_truck') NOT NULL DEFAULT 'bike',
  vehicle_number VARCHAR(30) NOT NULL UNIQUE,
  license_number VARCHAR(40),
  availability ENUM('ONLINE','OFFLINE') NOT NULL DEFAULT 'OFFLINE',
  current_latitude DECIMAL(10,8),
  current_longitude DECIMAL(11,8),
  service_radius_km DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  location_updated_at TIMESTAMP NULL,
  total_deliveries INT NOT NULL DEFAULT 0,
  total_earnings DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Convert any legacy Rapido selections before removing 'rapido' from the enum
UPDATE deliveries SET provider = 'own_vehicle' WHERE provider = 'rapido';

ALTER TABLE deliveries
  MODIFY COLUMN provider ENUM('own_vehicle','captain') NOT NULL DEFAULT 'captain',
  ADD COLUMN captain_id INT NULL AFTER provider,
  ADD COLUMN status ENUM('PENDING','ASSIGNED','ACCEPTED','PICKED_UP','OUT_FOR_DELIVERY','DELIVERED','REJECTED') NOT NULL DEFAULT 'PENDING' AFTER captain_id,
  ADD COLUMN delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00 AFTER status,
  ADD COLUMN distance_km DECIMAL(6,2) NULL AFTER delivery_fee,
  ADD COLUMN assigned_at DATETIME NULL AFTER scheduled_at,
  ADD COLUMN accepted_at DATETIME NULL AFTER assigned_at,
  ADD COLUMN picked_up_at DATETIME NULL AFTER accepted_at,
  ADD COLUMN out_for_delivery_at DATETIME NULL AFTER picked_up_at,
  ADD COLUMN delivered_at DATETIME NULL AFTER out_for_delivery_at,
  ADD CONSTRAINT fk_deliveries_captain FOREIGN KEY (captain_id) REFERENCES users(id);

CREATE TABLE IF NOT EXISTS delivery_assignments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  delivery_id INT NOT NULL,
  captain_id INT NOT NULL,
  distance_km DECIMAL(6,2),
  status ENUM('PENDING','ACCEPTED','REJECTED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  offered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  responded_at TIMESTAMP NULL,
  UNIQUE KEY uq_delivery_captain (delivery_id, captain_id),
  FOREIGN KEY (delivery_id) REFERENCES deliveries(id) ON DELETE CASCADE,
  FOREIGN KEY (captain_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS delivery_status_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  delivery_id INT NOT NULL,
  status ENUM('PENDING','ASSIGNED','ACCEPTED','PICKED_UP','OUT_FOR_DELIVERY','DELIVERED','REJECTED') NOT NULL,
  changed_by INT,
  note VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (delivery_id) REFERENCES deliveries(id) ON DELETE CASCADE,
  FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  endpoint VARCHAR(500) NOT NULL UNIQUE,
  p256dh VARCHAR(255) NOT NULL,
  auth VARCHAR(255) NOT NULL,
  user_agent VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS password_resets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  role ENUM('wholesaler','retailer','captain') NOT NULL,
  mobile VARCHAR(15) NOT NULL,
  otp_hash VARCHAR(64) NOT NULL,
  attempts TINYINT NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_captains_availability ON captain_profiles(availability, current_latitude, current_longitude);
CREATE INDEX idx_deliveries_captain_status ON deliveries(captain_id, status);
CREATE INDEX idx_assignments_captain_status ON delivery_assignments(captain_id, status);
CREATE INDEX idx_delivery_history_delivery ON delivery_status_history(delivery_id);
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);
CREATE INDEX idx_password_resets_lookup ON password_resets(mobile, role, used_at, expires_at);
