-- Add captain profile photo column for Captain registration
USE retailbridge;

ALTER TABLE captain_profiles
  ADD COLUMN photo_url VARCHAR(500) NULL AFTER license_number;
