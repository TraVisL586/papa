ALTER TABLE appointment_calendar_authorizations
  ADD COLUMN write_requested boolean NOT NULL DEFAULT false;

ALTER TABLE appointment_calendar_connections
  ADD COLUMN can_write boolean NOT NULL DEFAULT false;
