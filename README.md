# dribble
A web game that trains ball and stick skills indoors


## Tracking test

`tracking-test/index.html` is a standalone page that checks how well a camera can follow the ball: pick a camera, tap the ball, and a ring follows it. All tracking happens on the device and no video leaves it.

Browsers only give camera access over https or on `localhost`. To try it on a laptop:

```
python3 -m http.server 8000
```

Then open http://localhost:8000/tracking-test/.
