# dribble
A web game that trains ball and stick skills indoors


## Tracking test

`tracking-test/index.html` is a standalone page that checks how well a camera can follow the ball: pick a camera, tap the ball, and a ring follows it. All tracking happens on the device and no video leaves it.

Browsers only give camera access over https or on `localhost`. To try it on a laptop:

```
python3 -m http.server 8000
```

Then open http://localhost:8000/tracking-test/.

## Lane runner

`lane-runner/` is the first game. Dribble left and right to steer a runner between three lanes, collect stars and avoid barriers. Start the camera, tap the ball, then put the ball on the left and right edge of the play area and confirm each with the button. After that the ball starts each game: hold it in the middle. A voice says which lane to go to next; turn it off with "Voice on".

On an iPhone, full screen works by adding the page to the Home Screen and opening it from there. "Try it without a ball" steers with a finger, mouse or arrow keys.

Open http://localhost:8000/lane-runner/ to try it on a laptop.

## Shared code

The words in `lane-runner/voice/` were made with the Kokoro text-to-speech model (Apache 2.0).

- `shared/tracker.js` follows the ball by its colour.
- `shared/camera.js` opens the camera and holds the iPhone workarounds.
