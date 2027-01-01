export function sensorLevel(value, warn, alert, rising) {
  if (!Number.isFinite(value)) return "invalid";
  if (rising) {
    if (alert != null && value >= alert) return "alert";
    if (warn != null && value >= warn) return "warn";
  } else {
    if (alert != null && value <= alert) return "alert";
    if (warn != null && value <= warn) return "warn";
  }
  return "ok";
}
