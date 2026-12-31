# Air Guitar

Pull a glowing string out of thin air with your webcam, then flick it to play.

Pinch with both hands and a string appears between your fingers. Pull your hands apart and the note drops. Let go of one end, keep holding the other, and you can slide the note with one hand while you pluck with the other. There is no hardware and nothing to wear, just a webcam.

![Demo with drawn hands: strings are pulled out of the air, stretched and plucked](docs/demo.gif)

## What's in it
- **Strings you hold.** The pitch follows the length while you stretch, and you can play a string that is still between your fingers.
- **Always in key.** Notes snap to the scale you pick, so random flicks still sound good.
- **Four sounds made in code.** Guitar, harp, electric and glass. There are no samples.
- **Two hand trackers.** Each side of the picture gets its own, because the second hand kept getting lost when one tracker had to look at the whole wide frame.
- **Live tracking panel.** It shows what the app sees: every pinch, flick and note.
- **Recorder built in.** It saves an MP4 with the app's sound in 16:9 or 9:16, including a Reel layout with your own title.
- **Private.** Everything runs on your computer. The video never leaves it.

## Install
You need Python 3 and Chrome. The hand tracker comes with the repository.

```bash
git clone https://github.com/Ravi-paribrajak/Air_Guitar.git
```

```bash
cd Air_Guitar/app
```

```bash
python3 serve.py
```

Then open http://localhost:8777, click **Start camera**, allow the camera and turn your sound on. Tips at the top of the screen walk you through the first notes.

On a Mac you can skip the terminal and double-click **Start Air Guitar.command**. If macOS says it can't be opened, right-click it and choose Open. Keep the Terminal window open while you play.

To see it without a camera, open http://localhost:8777/?sim.

I built and used it on a Mac. Windows and Linux should run the same code, but I have not tried them yet.

## Gestures
- **Make a string:** touch thumb and index finger together on both hands, then pull apart.
- **Pin it:** open your fingers. That end stays where you left it.
- **Play:** flick any stretched-out fingertip through a string. A faster flick is louder and brighter.
- **Change the note:** pinch either end and move it. Shorter is higher. You can keep plucking with the other hand while you do it.
- **Clear everything:** hold both fists for about half a second.

Every note snaps to the chosen scale, so random plucks still sound good.

## Keys
The main ones are also buttons at the bottom of the window. They hide when the mouse is still.

| Key | Action |
|---|---|
| Space / R | Record (3-2-1 countdown, saves an MP4 with the app's sound to Downloads) |
| V | Layout: 16:9, 9:16 crop, 9:16 stacked, Reel (black with your title) |
| T | Edit the title in the Reel layout |
| S | Sound: Guitar, Harp, Electric, Glass |
| K | Scale: C minor, A minor pentatonic, C major pentatonic, C major, D Hirajoshi, E minor blues, Free |
| L | "Live tracking" panel on or off |
| N | Note names on or off |
| H | Hands: red lines with green dots, neon, fingertips only |
| B | Background dimming |
| Z / C | Undo last string / clear all |
| P | Next camera |
| M / F / U / ? | Mirror / fullscreen / hide overlays / help |

Recordings contain the picture, the strings, the tracking panel and the title. The buttons, tips and countdown are never recorded.

## If something is off
- **The page never loads:** close every old Air Guitar Terminal window and start it again.
- **The camera is blocked:** the start screen says what to change. On macOS it is usually System Settings → Privacy & Security → Camera, then reopen the browser.
- **The picture is black:** another camera is selected. Press P.
- **Hands are not found:** put light on your hands, sit so both fit in the picture, and keep your palms or the sides of your hands towards the camera.
- **It feels slow:** close other heavy tabs. On slow computers the app switches to a lighter tracking mode by itself.

## How it's built
Plain JavaScript, Canvas and Web Audio, with no build step. MediaPipe finds 21 points on each hand. When a thumb and index finger touch, that is a pinch. When a fingertip's path crosses a string between two frames, that is a pluck, and its speed sets the volume. The guitar, harp and electric sounds come from Karplus-Strong string synthesis.

| File | What it does |
|---|---|
| `app/app.js` | tracking, gestures, strings, sound, drawing and recording |
| `app/index.html` | the page, buttons and help |
| `app/serve.py` | a tiny local server, because browsers only allow the camera on localhost |
| `app/lib/`, `app/models/` | MediaPipe's hand tracker and its model |
| `Start Air Guitar.command` | the double-click start for macOS |

## Credits
The idea of playing strings in mid-air comes from clips I saw online. I liked [yurii17k's version](https://www.instagram.com/yurii17k/) and wanted one I could play myself and share. The code, visuals and sounds here are my own. Hand tracking is by [MediaPipe](https://github.com/google-ai-edge/mediapipe), Apache 2.0 (licence in `app/lib/MEDIAPIPE_LICENSE`).

## Licence
MIT. See [LICENSE](LICENSE).

Built by Ravi Paribrajak. More builds on [YouTube](https://www.youtube.com/@Ravi_Paribrajak), [Instagram](https://www.instagram.com/ravi_paribrajakk/) and [GitHub](https://github.com/Ravi-paribrajak).
