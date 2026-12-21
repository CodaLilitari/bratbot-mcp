# Bratbot field notes · December 2026

These observations came from one stock X1 OMNI running firmware 2.3.9 and reporting hardware 0.1.1. The Windows prototype used Home Assistant and ECOVACS cloud services. The portable public build verifies the viewer through authenticated registry queries. Its tests use synthetic media and simulated devices. We have not repeated the complete hardware sequence with this exact checkout.

## A reply we could check

The operator heard synthesized speech through the robot. In the other direction, the operator corrected one transcript. By the time we requested a ten-second lookback, it returned no audio. We could not determine what happened to that particular recording.

We reproduced a related failure in a test by making recognition take longer than the rolling window. The client now selects the requested frames before recognition. The operator can ask for the full reply in that same tool response. In a follow-up call, six frames spanned 6.604 seconds. The six-second WAV agreed with the transcript, which took 3.145 seconds to produce. The session used estimated timing after hangup. That single check tells us little about speech recognition in other rooms.

## A stationary reference

With the robot charging, six 864 × 480 frames spanned 2.962 seconds. The most recent frame was 63 ms old by PC receipt time. Comparison matched 337 background features. All 100 tracked features in the central selection matched with zero median displacement in both axes. These are image measurements. The test did not measure network latency from the camera or distance to an obstacle.

## Steering and stopping

In separate supervised turns, reversing the order of the 300 ms left and right commands reproduced changes of +11 and −10 in the reported heading. The robot marked its position invalid. Shorter trials were more variable, and one 150 ms response resembled the stop-only comparison. The prototype also exercised brief commands during a voice call.

The scheduled duration describes the requested joystick input. The controller makes two independent release attempts. Neither an accepted request nor a return to idle proves when the wheels stopped. We have no calibrated distance, braking time or autonomous navigation result.

## Reproduce the software checks

See [Windows validation](WINDOWS.md#offline-validation), the [voice extension tests](native/VOICE.md) and the [review guide](REVIEW.md). The demos use generated input. No household recordings, credentials, device identifiers or maps are needed.
