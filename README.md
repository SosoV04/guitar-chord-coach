# 🎸 Chord Coach

A small web app for learning guitar chords fast, and (coming soon) playing along with songs from YouTube.

## What's in it now
- **Chords**: diagrams for the beginner chords, sevenths and a few next-step chords. Tap one to hear it.
- **Flashcards**: see a chord name, make the shape, flip to check. Chords you miss come up more often.
- **Name it**: see a diagram, pick the right chord name.
- **Chord changes**: the one-minute changes exercise, with your best score saved per chord pair.
- **Play along**: paste a YouTube link, press **Listen & detect chords**, share the tab's audio and play the video. Chords are detected in your browser as the song plays and shown with diagrams (current and next chord). Songs are saved, so the second time through the chords appear right on cue. You can fix any chord by hand.

## How chord detection works
Everything runs in the browser (`js/detect.js`): the tab's audio goes through an FFT, gets folded into a 12-note "chroma" profile, and is matched against major and minor chord templates. A chord is only added once it has held steady for about a second, which filters out talking and noise. It works best on songs where the guitar is clear; tutorial videos with a lot of talking will need a few fixes by hand.

## Running it
It's a plain static site with no build step. Open it on GitHub Pages, or run `python3 -m http.server` in this folder and visit http://localhost:8000.
