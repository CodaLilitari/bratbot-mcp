import assert from 'node:assert/strict';
import test from 'node:test';
import { runtime } from './runtime.mjs';

const { EcovacsDevice } = runtime('ecovacs-deebot');
const CapabilityManager = runtime('ecovacs-deebot/library/managers/capabilityManager');
const CommandDispatcher = runtime('ecovacs-deebot/library/managers/commandDispatcher');
const commands = runtime('ecovacs-deebot/library/command');

function offlineRobot(deviceClass) {
  // Use the published run() and model resolver without constructing a session.
  const bot = Object.create(EcovacsDevice.prototype);
  bot.deviceClass = deviceClass;
  bot.vacuum = { class: deviceClass };
  bot.capabilityManager = new CapabilityManager(bot);
  bot.vacBotCommand = commands;
  bot.dispatcher = new CommandDispatcher(bot);
  assert.equal(bot.getProductName(), 'DEEBOT X1 OMNI');
  assert.equal(bot.getPlatformType(), 'X1');

  const sent = [];
  bot.ecovacs = {
    sendCommand({ name, args }) {
      const payload = Array.isArray(args) ? [...args] : { ...args };
      delete payload.id; // Per-command request ID
      sent.push({ name, payload });
      return true;
    },
  };
  return (input, name, payload) => {
    sent.length = 0;
    assert.equal(bot.run(...input), true, input.join(' '));
    assert.deepEqual(sent, [{ name, payload }], input.join(' '));
  };
}

for (const deviceClass of ['1b23du', '1vxt52']) {
  test(`X1 OMNI ${deviceClass} dispatches telemetry, stop and dock`, () => {
    const check = offlineRobot(deviceClass);
    check(['GetBatteryState'], 'getBattery', {});
    check(['GetPosition'], 'getPos', ['chargePos', 'deebotPos']);
    check(['Stop'], 'clean', { act: 'stop' });
    check(['Charge'], 'charge', { act: 'go' });
  });

  test(`X1 OMNI ${deviceClass} GoToPosition uses clean_V2 mapPoint with donotClean=0`, () => {
    const check = offlineRobot(deviceClass);
    check(['GoToPosition', '0,-125'], 'clean_V2', {
      act: 'start', mode: '', router: 'plan',
      content: { type: 'mapPoint', total: 0, count: 0, donotClean: 0, value: '0,-125' },
    });
  });

  test(`X1 OMNI ${deviceClass} directional motion has its own stop command`, () => {
    const check = offlineRobot(deviceClass);
    check(['MoveForward'], 'move', { act: 'forward' });
    check(['MoveBackward'], 'move', { act: 'backward' });
    check(['Move', 'forward'], 'move', { act: 'forward' });
    check(['Move', 'backward'], 'move', { act: 'backward' });
    check(['Move', 'left'], 'move', { act: 'SpinLeft' });
    check(['Move', 'right'], 'move', { act: 'SpinRight' });
    check(['Move', 'turn_around'], 'move', { act: 'trunAround' });
    check(['Move', 'stop'], 'move', { act: 'stop' });
  });
}
