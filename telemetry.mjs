const cleanStates = new Set([
  'auto', 'spot', 'stop', 'pause', 'edge', 'idle', 'move', 'going',
  'returning', 'singleRoom', 'area', 'customArea', 'mapPoint',
]);
const chargeStates = new Set(['charging', 'returning', 'idle', 'completed']);
const fields = ['pose', 'charger', 'battery', 'clean', 'charge', 'firmware', 'hardware'];

function position(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { x, y, a, invalid } = value;
  if (invalid !== undefined && invalid !== false && invalid !== 0) return null;
  return [x, y, a].every(Number.isFinite) ? { x, y, angle: a } : null;
}

function version(value) {
  return typeof value === 'string' && /^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value) ? value : null;
}

export class Telemetry {
  #now;
  #map;
  #generation;
  #readings;

  constructor(now = Date.now) {
    this.#now = now;
    this.reset();
  }

  reset() {
    this.#map = null;
    this.#generation = 0;
    this.#readings = {};
  }

  #record(field, value) {
    if (value === null) delete this.#readings[field];
    else this.#readings[field] = { value, at: this.#now() };
  }

  ingest(eventName, value) {
    switch (eventName) {
      case 'Position': return this.#record('pose', position(value));
      case 'ChargingPosition': return this.#record('charger', position(value));
      case 'BatteryInfo':
        return this.#record('battery', Number.isFinite(value) && value >= 0 && value <= 100 ? value : null);
      case 'CleanReport': return this.#record('clean', cleanStates.has(value) ? value : null);
      case 'ChargeState': return this.#record('charge', chargeStates.has(value) ? value : null);
      case 'FirmwareVersion': return this.#record('firmware', version(value));
      case 'HardwareVersion': return this.#record('hardware', version(value));
      case 'CurrentMapId': {
        const valid = Number.isSafeInteger(value) ||
          (typeof value === 'string' && /^[\w.-]{1,128}$/.test(value));
        const key = valid ? String(value) : null;
        if (valid && this.#map === key) return;
        // Initial map identification can arrive after the first position.
        if (!valid || this.#map !== null) {
          delete this.#readings.pose;
          delete this.#readings.charger;
        }
        if (!valid) return;
        this.#map = key;
        this.#generation++;
      }
    }
  }

  snapshot() {
    const now = this.#now();
    const result = { mapGeneration: this.#generation, ageMs: {} };
    for (const field of fields) {
      const reading = this.#readings[field];
      const value = reading?.value ?? null;
      result[field] = value && typeof value === 'object' ? { ...value } : value;
      result.ageMs[field] = reading ? Math.max(0, now - reading.at) : null;
    }
    return result;
  }
}
