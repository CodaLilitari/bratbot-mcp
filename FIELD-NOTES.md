# Bratbot field notes · December 2026

These observations came from one stock X1 OMNI running firmware 2.3.9 and reporting hardware 0.1.1. The Windows prototype used Home Assistant and ECOVACS cloud services. The portable client verifies the viewer through authenticated registry queries. The automated tests use synthetic media and simulated devices. The notes below describe separate supervised trials.

## A visit from ChatGPT

On 22 December a private ChatGPT plugin paired with the Windows launcher. The first attempt to call the postcard failed during tool discovery. After simplifying the tool schemas, switching the ChatGPT transport to JSON responses and refreshing the tools, ChatGPT listed 13 tools. We did not isolate which change mattered.

In an existing 5.6 Sol Pro conversation, the model reported the stamp, both objects, their colors and their positions on a new synthetic card. Only the image contained the layout. The owner opened the visit on the PC. The same chat started the live view, described the camera image, chose a line in the Lily voice and requested nine seconds of listening. The owner confirmed both that the line was audible and that the returned transcript matched the spoken reply. The PC logged the disconnect. A separate Home Assistant check reported `stopped` and `streaming: false`.

For a separate driving turn in the same visit, the owner stood beside the robot and allowed one short move. The permission check first returned waiting. The next check reported permission. The chat got a fresh picture and requested one **150 ms forward** tap from the charging contacts. It did not claim to be clear of the dock.

The chat reported manual mode, an idle report 5.22 seconds later and two replies to the release requests. The pose was invalid and image matching was inconclusive. The requested press duration and report interval do not measure actual wheel time or distance. After disconnect a separate read found the robot returning on its own. A later read showed it charging, idle and at 100%. The server received one drive call and no request to send it home.

This path used the PC’s saved viewer access. The owner did not have to relay images, operate a remote desktop or use a phone. The visit still needed an internet connection for ChatGPT, Tailscale and ECOVACS.

## A reply we could check

The operator heard synthesized speech through the robot. In the other direction, the operator corrected one transcript. By the time we requested a ten-second lookback, it returned no audio. We could not determine what happened to that particular recording.

We reproduced a related failure in a test by making recognition take longer than the rolling window. The client now selects the requested frames before recognition. The operator can ask for the full reply in that same tool response. In a follow-up call, six frames spanned 6.604 seconds. The six-second WAV agreed with the transcript, which took 3.145 seconds to produce. The session used estimated timing after hangup. That single check tells us little about speech recognition in other rooms.

## A first session from Claude

On 21 December the public build ran in Claude Desktop 19.39161.7 on Windows 11. The request came from a phone chat linked to that PC. Saved viewer access opened the view with no browser page. The first frame and three frames from the last five seconds all arrived as 864 × 480 pictures.

The owner heard a 3.8-second line in the Red voice and answered it. The six-second reply took 5.2 seconds to transcribe. The words were right except for the name, “Red”. Disconnect released the view. Timing was again estimated after hangup, which points to an older copy of the voice extension.

This was a single session. We did not interrupt a call, recover from an unconfirmed Stop or read telemetry in it.

## A first drive from Claude

On 22 December a host moved the stock X1 OMNI for the first time. A person stood beside it and pressed **Allow** on the PC. The robot started on its charging contacts, facing out. The change is what the robot reported in its own units, which look like millimetres and degrees. Nobody measured it.

| Press | Held | Reported change | What happened |
| --- | ---: | --- | --- |
| Forward | 300 ms | 64 | It left the contacts. |
| — | — | About 90° right | It started home by itself, 12 to 20 seconds after it went idle. |
| Forward | 600 ms | 39 | The call ended that trip, then pushed on without a new look, into the side of the station. |
| Left, four times | 300 to 1,000 ms | 10°, 20°, 1°, 4° | It wedged itself. |
| Forward | 600 ms | 9 | Still wedged. The person set it straight by hand. |
| Forward, five times | 600 to 1,000 ms | 55, 100, 67, 96, 92 | It drove out and clear, 410 in all. |

All 12 presses got two answered releases and ended with an idle report. We saw it start home only that once. The second try began off the contacts. A full second moved it 67 to 100. We have no figures for open floor.

Two things changed because of this. A call that ends a trip home no longer moves the robot. It returns new pictures instead. `bratbot_send_home` was added.

About ten minutes later the robot was still where the drive had left it, idle at 98%. A person pressed **Allow** again and one request sent it home. It docked itself in 53 seconds, and a separate reading showed it charging. The camera was off. Nobody pressed **STOP** in either session, so how late that lands is still unknown.

## A first visit from the web

Later on 22 December a chat on claude.ai used the robot through [Tailscale Funnel](CLAUDE-WEB.md). It ran an older Claude model that had not used the tools before. The owner added the connector, typed the code once and stayed near the robot.

In eight minutes it started the camera, spoke, listened, asked to drive and made one forward move toward the owner. The owner heard it. One reply was transcribed word for word. The move returned pictures from before and after. The robot then went back to its dock by itself, the second time we have seen that.

| What went wrong | What changed |
| --- | --- |
| Before the visit, the second call of a test came back as Bad Gateway and never arrived. Tailscale keeps idle connections for 90 seconds and this server closed them after about five. | The server now keeps them for 120. With a copy of that proxy, 257 of 1,600 calls failed at the critical moment before and none after. |
| The first spoken line failed with “could not render”. It is 9.6 seconds long. Preparing it takes about five seconds on that PC, and 25 on a busy test machine. The limit was 12, and another job had just started. That is the likely cause, not a proven one. | The limit is 45 seconds, and running out of time has its own message. |
| The model gave `bratbot_listen` its line as `text`, the name `bratbot_speak` uses. | Both names work. |
| It could not tell whether a spoken line had been heard. | The tool now points to `bratbot_listen`, which waits for an answer. |

While looking into this we found that the voices read a heart or an asterisk out by name. Symbols are now left out.

The model asked for two more things. Both need the robot: hearing the robot’s own voice through its microphone as proof that a line played, and holding off the trip home while a person allows driving.

## Hearing names

That mistake led to a change. The recognizer had been told to expect only “Bratbot”. It now expects Red, Coda and Lily too. We compared both settings offline with the same pinned model, on synthetic speech in several accents with simulated room noise. The wording was picked on other clips.

| Offline check | Bratbot only | All four names |
| --- | --- | --- |
| Lines that address someone, name heard | 18 of 56 | 45 of 56 |
| Ordinary sentences, every word right | 37 of 48 | 39 of 48 |
| Mumbling and garbled sound, a name invented | 1 of 50 | 3 of 50 |

“Red” with an open vowel, close to “Rad”, was still written correctly only 2 times in 21. Treat a name in a short or unclear reply as a hint. This has not been repeated through the robot’s microphone.

## A stationary reference

With the robot charging, six 864 × 480 frames spanned 2.962 seconds. The most recent frame was 63 ms old by PC receipt time. Comparison matched 337 background features. All 100 tracked features in the central selection matched with zero median displacement in both axes. These are image measurements. The test did not measure network latency from the camera or distance to an obstacle.

## Steering and stopping

In separate supervised turns, reversing the order of the 300 ms left and right commands reproduced changes of +11 and −10 in the reported heading. The robot marked its position invalid. Shorter trials were more variable, and one 150 ms response resembled the stop-only comparison. The prototype also exercised brief commands during a voice call.

The scheduled duration describes the requested joystick input. The controller makes two independent release attempts. Neither an accepted request nor a return to idle proves when the wheels stopped. We have no calibrated distance, braking time or autonomous navigation result.

## Reproduce the software checks

See [Windows validation](WINDOWS.md#offline-validation), the [voice extension tests](native/VOICE.md) and the [review guide](REVIEW.md). The demos use generated input. No household recordings, credentials, device identifiers or maps are needed.
