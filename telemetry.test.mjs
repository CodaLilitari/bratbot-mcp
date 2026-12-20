import test from 'node:test';
import assert from 'node:assert/strict';
import { Telemetry } from './telemetry.mjs';

const missing = {
  pose: null, charger: null, battery: null, clean: null, charge: null,
  firmware: null, hardware: null,
};
const empty = { ...missing, mapGeneration: 0, ageMs: { ...missing } };
const origin = { x: 0, y: 0, a: 0, invalid: false };

test('only validated fields are copied and aged independently, including zeroes', () => {
  let t = 0;
  const store = new Telemetry(() => t);
  assert.deepEqual(store.snapshot(), empty);
  const input = { ...origin, serial: 'private' };
  store.ingest('Position', input);
  input.x = 24;
  t = 10;
  store.ingest('ChargingPosition', { x: -4, y: 5, a: 0, extra: 'private' });
  store.ingest('BatteryInfo', 0);
  store.ingest('CleanReport', 'customArea');
  store.ingest('ChargeState', 'completed');
  store.ingest('HardwareVersion', '0.1.1');
  store.ingest('FirmwareVersion', '2.3.9');
  store.ingest('DeviceId', 'private');
  store.ingest('__proto__', 'private');
  t = 12;
  const result = store.snapshot();
  assert.deepEqual(result, {
    pose: { x: 0, y: 0, angle: 0 }, charger: { x: -4, y: 5, angle: 0 },
    battery: 0, clean: 'customArea', charge: 'completed', firmware: '2.3.9',
    hardware: '0.1.1', mapGeneration: 0,
    ageMs: { pose: 12, charger: 2, battery: 2, clean: 2, charge: 2, firmware: 2, hardware: 2 },
  });
  result.pose.x = 50;
  result.charger.angle = 90;
  assert.equal(store.snapshot().pose.x, 0);
  assert.equal(store.snapshot().charger.angle, 0);
  t = -1;
  assert.equal(store.snapshot().ageMs.charger, 0);
  store.reset();
  assert.deepEqual(store.snapshot(), empty);
});

test('invalid poses clear both the value and timestamp without losing the dock', () => {
  const store = new Telemetry(() => 1);
  store.ingest('ChargingPosition', origin);
  for (const bad of [null, {}, { ...origin, x: NaN }, { ...origin, y: Infinity },
    { ...origin, a: '0' }, { ...origin, invalid: true }, { ...origin, invalid: 1 }]) {
    store.ingest('Position', origin);
    store.ingest('Position', bad);
    const { pose, charger, ageMs } = store.snapshot();
    assert.equal(pose, null);
    assert.equal(ageMs.pose, null);
    assert.deepEqual(charger, { x: 0, y: 0, angle: 0 });
  }
});

test('map changes invalidate both positions and only expose a local counter', () => {
  const store = new Telemetry(() => 7);
  store.ingest('Position', origin);
  store.ingest('ChargingPosition', origin);
  store.ingest('BatteryInfo', 100);
  store.ingest('CurrentMapId', 0);
  store.ingest('CurrentMapId', '0');
  assert.equal(store.snapshot().mapGeneration, 1);
  assert.ok(store.snapshot().pose);
  assert.ok(store.snapshot().charger);
  store.ingest('CurrentMapId', 'private-map');
  assert.deepEqual(store.snapshot(), {
    ...missing, battery: 100, mapGeneration: 2, ageMs: { ...missing, battery: 0 },
  });
  store.reset();
  assert.deepEqual(store.snapshot(), empty);
  store.ingest('CurrentMapId', 'private-map');
  assert.equal(store.snapshot().mapGeneration, 1);
  store.ingest('Position', origin);
  store.ingest('ChargingPosition', origin);
  store.ingest('CurrentMapId', null);
  assert.deepEqual(store.snapshot(), { ...empty, mapGeneration: 1 });
});

test('unexpected statuses, malformed data and diagnostics fail closed', () => {
  const store = new Telemetry();
  for (const [event, valid, bad] of [
    ['CleanReport', 'singleRoom', 'hidden'],
    ['ChargeState', 'charging', new Error('private')],
    ['BatteryInfo', 15, '15'], ['BatteryInfo', 15, -1], ['BatteryInfo', 90, 101],
    ['FirmwareVersion', '1.2.3', '1.2.3 private'], ['HardwareVersion', '0.1.1', 'private'],
    ['ChargingPosition', origin, { x: 1, y: 2 }],
  ]) {
    store.ingest(event, valid);
    assert.notDeepEqual(store.snapshot(), empty);
    store.ingest(event, bad);
    assert.deepEqual(store.snapshot(), empty);
  }
});
