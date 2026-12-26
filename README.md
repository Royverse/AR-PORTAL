# AR Portal

A doorway that opens onto a 360° world. It stands in a quiet room at dusk; look through it, then step through it, turn round and see the room through the door behind you.

Live at [roymootsana.art/ar-portal](https://roymootsana.art/ar-portal/). First built in 2018 as a marker-based AR experiment.

## Three ways in

- **On screen** (`index.html`, any browser): drag to walk round the door, move the pointer or tilt the phone to look past its edges, tap the opening (or press ↑, or the button) to walk through. Inside, drag or move the phone to look around.
- **In your room** (WebXR `immersive-ar` with hit-test, Chrome on Android): the door stands life-size on your floor. Walk through it; from inside, your own room is what you see through the doorway.
- **With a printed marker** (`marker.html`, A-Frame 1.5 + AR.js 3.4.8): the original version. The portal stands on a [Hiro marker](./assets/hiro-marker.jpg).

## How it works (`js/stage.js`)

- One Three.js scene holds both sides. A mask the size of the opening writes 1 into the stencil buffer; the world beyond draws only where the stencil is 1, the room only where it is not. Crossing the plane inside the opening swaps the two. Within a hand's width of the plane, where the near plane would clip the mask, only the side the camera faces is drawn.
- The worlds are equirectangular panoramas (`assets/worlds/`), sampled in a shader so a new world fades in over the old one. Motes at many depths (lanterns, dust, light running down a corridor) give the opening its parallax.
- Up close the 4096 px panoramas are magnified two or three times, so they are pre-sharpened once (unsharp mask, kept 4:4:4), sharpened again in the shader only where they are magnified (contrast-adaptive, so edges don't ring), and a few hundred hard-edged glints hang within a few metres of the viewer for the eye to land on. When frames stay slow the resolution steps down first; the shader sharpening is the last thing to go.
- The floor is lit by the world on the other side: the light's colour is read from a blurred mip of the panorama, and the opening is reflected in the floor by tracing the mirrored view ray back to the door plane.
- The same stencil setup runs in WebXR, so the real room shows through the doorway from inside.

## Files

```
index.html       the doorway (Three.js 0.160 from jsDelivr)
js/stage.js      scene, stencil portal, camera moves, WebXR
css/stage.css
marker.html      marker AR (A-Frame + AR.js): js/portal-engine.js, js/portal-cube.js, js/worlds.js, css/portal.css
assets/          panoramas, Hiro marker, icons
```

No build step: serve the folder (`npx serve .`). WebXR and the camera need HTTPS or localhost.
