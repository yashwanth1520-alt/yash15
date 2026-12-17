CREATE DATABASE IF NOT EXISTS retailbridge CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE retailbridge;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(40) NOT NULL UNIQUE,
  role ENUM('wholesaler','retailer','captain','admin') NOT NULL,
  owner_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL,
  mobile VARCHAR(15) NOT NULL,
  shop_name VARCHAR(160),
  telephone VARCHAR(20),
  shop_address TEXT,
  latitude DECIMAL(10,8),
  longitude DECIMAL(11,8),
  upi_id VARCHAR(120),
  is_online BOOLEAN NOT NULL DEFAULT TRUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_mobile_role (mobile, role)
);

CREATE TABLE IF NOT EXISTS products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  wholesaler_id INT NOT NULL,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(100) NOT NULL,
  description TEXT,
  price DECIMAL(10,2) NOT NULL,
  min_quantity INT NOT NULL DEFAULT 1,
  stock_quantity INT NOT NULL DEFAULT 0,
  unit VARCHAR(30) NOT NULL DEFAULT 'piece',
  image_url VARCHAR(500),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  approval_status ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  rejection_reason VARCHAR(255),
  reviewed_by INT,
  reviewed_at DATETIME,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (wholesaler_id) REFERENCES users(id),
  FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS addresses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  retailer_id INT NOT NULL,
  label VARCHAR(80) DEFAULT 'Shop',
  recipient_name VARCHAR(120) NOT NULL,
  mobile VARCHAR(15) NOT NULL,
  address_line TEXT NOT NULL,
  city VARCHAR(100) NOT NULL,
  state VARCHAR(100) NOT NULL,
  pincode VARCHAR(10) NOT NULL,
  latitude DECIMAL(10,8),
  longitude DECIMAL(11,8),
  is_default BOOLEAN DEFAULT FALSE,
  FOREIGN KEY (retailer_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_number VARCHAR(40) NOT NULL UNIQUE,
  checkout_group_id VARCHAR(40),
  retailer_id INT NOT NULL,
  wholesaler_id INT NOT NULL,
  address_id INT NOT NULL,
  subtotal DECIMAL(10,2) NOT NULL,
  delivery_charge DECIMAL(10,2) NOT NULL DEFAULT 0,
  platform_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  admin_upi_id VARCHAR(120),
  total DECIMAL(10,2) NOT NULL,
  payment_method ENUM('cod','upi','online') NOT NULL DEFAULT 'cod',
  payment_status ENUM('pending','paid','failed') NOT NULL DEFAULT 'pending',
  payment_gateway VARCHAR(40) NULL,
  razorpay_order_id VARCHAR(120) NULL,
  razorpay_payment_id VARCHAR(120) NULL,
  razorpay_signature VARCHAR(255) NULL,
  wholesaler_paid BOOLEAN NOT NULL DEFAULT FALSE,
  wholesaler_paid_at DATETIME NULL,
  wholesaler_payout_ref VARCHAR(120) NULL,
  status ENUM('placed','accepted','packed','out_for_delivery','delivered','cancelled') NOT NULL DEFAULT 'placed',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (retailer_id) REFERENCES users(id),
  FOREIGN KEY (wholesaler_id) REFERENCES users(id),
  FOREIGN KEY (address_id) REFERENCES addresses(id)
);

CREATE TABLE IF NOT EXISTS order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  product_name VARCHAR(160) NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  quantity INT NOT NULL,
  line_total DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE IF NOT EXISTS captain_profiles (
  user_id INT PRIMARY KEY,
  vehicle_type ENUM('bike','scooter','auto','van','mini_truck') NOT NULL DEFAULT 'bike',
  vehicle_number VARCHAR(30) NOT NULL UNIQUE,
  license_number VARCHAR(40),
  photo_url VARCHAR(500),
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

CREATE TABLE IF NOT EXISTS deliveries (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL UNIQUE,
  provider ENUM('own_vehicle','captain') NOT NULL DEFAULT 'captain',
  captain_id INT,
  status ENUM('PENDING','ASSIGNED','ACCEPTED','PICKED_UP','OUT_FOR_DELIVERY','DELIVERED','REJECTED') NOT NULL DEFAULT 'PENDING',
  delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  distance_km DECIMAL(6,2),
  vehicle_details VARCHAR(160),
  driver_name VARCHAR(120),
  driver_mobile VARCHAR(15),
  scheduled_at DATETIME,
  assigned_at DATETIME,
  accepted_at DATETIME,
  picked_up_at DATETIME,
  out_for_delivery_at DATETIME,
  delivered_at DATETIME,
  tracking_note VARCHAR(255),
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (captain_id) REFERENCES users(id)
);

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
  role ENUM('wholesaler','retailer','captain','admin') NOT NULL,
  mobile VARCHAR(15) NOT NULL,
  otp_hash VARCHAR(64) NOT NULL,
  attempts TINYINT NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reviews (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  retailer_id INT NOT NULL,
  wholesaler_id INT NOT NULL,
  rating TINYINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY one_review_per_order (order_id),
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (retailer_id) REFERENCES users(id),
  FOREIGN KEY (wholesaler_id) REFERENCES users(id)
);

CREATE INDEX idx_products_wholesaler ON products(wholesaler_id);
CREATE INDEX idx_orders_retailer ON orders(retailer_id);
CREATE INDEX idx_orders_wholesaler ON orders(wholesaler_id);
CREATE INDEX idx_orders_checkout_group ON orders(checkout_group_id);
CREATE INDEX idx_captains_availability ON captain_profiles(availability, current_latitude, current_longitude);
CREATE INDEX idx_deliveries_captain_status ON deliveries(captain_id, status);
CREATE INDEX idx_assignments_captain_status ON delivery_assignments(captain_id, status);
CREATE INDEX idx_delivery_history_delivery ON delivery_status_history(delivery_id);
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);
CREATE INDEX idx_password_resets_lookup ON password_resets(mobile, role, used_at, expires_at);
