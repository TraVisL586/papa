ALTER TABLE appointment_preferences ALTER COLUMN voice_enabled SET DEFAULT true;
UPDATE appointment_preferences SET voice_enabled = true WHERE voice_enabled IS DISTINCT FROM true;
