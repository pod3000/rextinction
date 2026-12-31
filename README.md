# REXTINCTION

A browser-playable 3D endless runner: a T. rex sprints across an Arizona-style desert from noon to night, through thunderstorms, volcanic eruptions, and falling asteroids.

Play: https://pod3000.github.io/rextinction/

Based on the original [Dino Run 3D](https://github.com/inetzombie/dino-run-3d) by inetzombie ([play the original](https://inetzombie.github.io/dino-run-3d/)).

## Controls

- **Jump:** Space, Up arrow, W, or tap / swipe up on mobile
- **Duck / fast-fall:** Down arrow, S, or swipe down on mobile
- **Change lanes:** Left / Right arrows, A / D, or swipe left / right
- **Pause:** P or Escape
- **After a crash:** Space or tap skips to the explosion, then again to run; R restarts at once

## World ranking

Runs from 0 m can earn a place in the world top 100. The server behind it is in [leaderboard/](leaderboard/README.md).

## Run locally

The GitHub publishing connector used for this repository only accepts text, so the binary game assets are stored as encoded text in `.deploy/`. Restore the original files, then serve the folder:

```sh
python3 restore_assets.py
python3 -m http.server 8080
```

Open http://localhost:8080. The GitHub Pages workflow restores and verifies these assets automatically.

## Credits

- **T. rex:** [Animated T-Rex Dinosaur Biting Attack Loop](https://sketchfab.com/3d-models/animated-t-rex-dinosaur-biting-attack-loop-5bbcadb7d9274843abb5ada35767dba1) by [LasquetiSpice](https://sketchfab.com/LasquetiSpice), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Modified: converted to metallic-roughness PBR materials, recolored toward grey-brown, and animated procedurally.
- **Poly Haven (CC0):** [Clarens Midday HDRI](https://polyhaven.com/a/clarens_midday), [Gravelly Sand](https://polyhaven.com/a/gravelly_sand), [Rock Face 03](https://polyhaven.com/a/rock_face_03), and [Namaqualand Rocks 01](https://polyhaven.com/a/namaqualand_rocks_01).
- **Three.js r170:** [three.js](https://threejs.org/), MIT License. See [vendor/three/LICENSE](vendor/three/LICENSE).
- **Sound effects:** mixed from real animal, impact, thunder, rain, and volcano recordings in the USC Cinema / Sunset Editorial sound effects collection on the Internet Archive (CC0).
- Cacti, desert plants, pterosaurs, mesa geometry, storms, volcanoes, and asteroids are generated procedurally.

See [CREDITS.md](CREDITS.md) for the full asset list.
