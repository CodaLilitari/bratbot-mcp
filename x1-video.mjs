// X1 Video Manager button mapping.
// The value of "a" is a protocol parameter, not a measured rotation.
const actions = Object.freeze({
  forward: {act:'forward', a:0},
  backward: {act:'backward', a:0},
  left: {act:'turnLeft', a:90},
  right: {act:'turnRight', a:90},
  stop_drive: {act:'stop'}
});

export const timing = Object.freeze({pressMs:30, repeatMs:3000, releaseMs:30});
// PC side-button presets, in milliseconds. Both finish before the backup release.
export const tapDurations=Object.freeze([150,300]);
// Longer ones need the window a person opened on the PC. They get a later backup.
export const permitDurations=Object.freeze([...tapDurations,600,1000]);

export function videoAction(action) {
  if (typeof action !== 'string' || !Object.hasOwn(actions, action))
    throw new RangeError('Unknown X1 video direction.');
  return {...actions[action]};
}

// The app wraps these JSON bytes in a cloud message. No account details live here.
export function videoMessage(action) {
  const now = new Date();
  const ts = String(now.getTime());
  const bdTaskID = ts + String(100 + Math.floor(Math.random() * 899));
  return {
    name:'move', ct:'m',
    payload:{
      header:{pri:2, ver:'0.0.22', ts, tzm:-now.getTimezoneOffset()},
      body:{data:{...videoAction(action), bdTaskID}}
    }
  };
}

// sendMessage is the owner's one-way message transport. A pending send never
// delays release. Require a finite hold and serialize gestures on this pad.
export function createVideoPad(sendMessage) {
  if (typeof sendMessage !== 'function') throw new TypeError('Missing message transport.');
  let active = null;
  let uncertain = false;
  function press(direction, holdMs) {
    videoAction(direction);
    if (direction === 'stop_drive' || !Number.isSafeInteger(holdMs) ||
        holdMs < 1 || holdMs > 2147483647) throw new RangeError('Expected direction and finite hold in ms.');
    if (active) throw new Error('Release pending for previous press.');
    if (uncertain) throw new Error('Previous send failed. Check the robot before opening another controller.');
    let repeat, deadline, released = false;
    const end = Date.now() + holdMs;
    const attempts = [];
    const {promise:finished, resolve} = Promise.withResolvers();
    function emit(action) {
      let result;
      try {
        result = Promise.resolve(sendMessage(videoMessage(action)));
      } catch (error) {
        result = Promise.reject(error);
      }
      result.catch(release);
      attempts.push(result);
    }
    function tick() {
      if (released) return;
      // Do not replay a stale press after the PC resumes from sleep.
      if (Date.now() >= end) return release();
      repeat = setTimeout(tick, timing.repeatMs);
      emit(direction);
    }
    function release() {
      if (released) return;
      released = true;
      clearTimeout(repeat);
      clearTimeout(deadline);
      setTimeout(() => {
        emit('stop_drive');
        Promise.allSettled(attempts).then(results=>{
          uncertain=results.some(r=>r.status==='rejected'||r.value===false||r.value?.error);
          active=null;
          resolve(results);
        });
      }, timing.releaseMs);
    }
    active = release;
    deadline = setTimeout(release, holdMs);
    repeat = setTimeout(tick, timing.pressMs);
    return finished;
  }
  function release() { active?.(); }
  return {press, release, cancel:release};
}
