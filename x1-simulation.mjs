// Deterministic kinematic example. The rates are synthetic, with no robot transport.
export async function rehearse({direction,scenario}){
  const rate=direction==='left'?30:-30;
  const deadlineMs=150;
  const stops={obstacle:60,stop:60,disconnect:Infinity};
  if(!['left','right'].includes(direction)||!Object.hasOwn(stops,scenario))throw RangeError('Unknown fixture');
  const elapsed=Math.min(stops[scenario],deadlineMs);
  return {source:'synthetic-test',simulated:true,physicalCommandSent:false,
    direction,scenario,turnDegrees:rate*elapsed/1000,displacementMm:0,moving:false,armed:false,
    stoppedBy:elapsed===deadlineMs?'timeout':scenario,deviceBehavior:'unverified'};
}
