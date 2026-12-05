# 🎸 Chord Coach

A small web app for learning guitar chords fast, and (coming soon) playing along with songs from YouTube.

## What's in it now
- **My songs**: every song you've saved, on every device you sign in on. Rename a song with ✏️ (it syncs), drag the ⠿ handle to put songs in your own order (works with a finger or the mouse, or the arrow keys, and the order syncs too), search, then tap **Play** to open it with the game ready (an uploaded video downloads from your account if it isn't on this device). Sign-in for syncing lives here too.
- **Chords**: diagrams for the beginner chords, sevenths and a few next-step chords. Tap one to hear it.
- **Flashcards**: see a chord name, make the shape, flip to check. Chords you miss come up more often.
- **Name it**: see a diagram, pick the right chord name.
- **Chord changes**: the one-minute changes exercise, with your best score saved per chord pair.
- **Fretboard**: the whole neck with every note labelled. Tap a fret to hear it, light up every C (or any note), and quiz yourself with "Find the note".
- **Play along**: choose a video from your phone or computer (for example an Instagram tutorial you saved) and the chords are found automatically. As it plays, a full guitar neck lights up the exact strings and frets to play, with the next chord shown faintly. For riffs, tap single notes onto the neck at the right moment. Uploaded videos stay in your browser (IndexedDB), nothing is sent anywhere.
- **Play it** (game): press 🎮 in Play along. The song scrolls past as guitar tab (six string lanes, fret numbers coloured by finger, ↓/↑ strum arrows from the strums detected in the video), you play them on your guitar, and the microphone checks each one: Perfect, Good or Missed, with streaks and a best score per song. "Wait for me" pauses the video until you play the right thing.
- **Import a tab**: MusicXML files (exported from Guitar Pro, MuseScore, TuxGuitar or Songsterr; exact rhythm, hammer-ons, pull-offs, repeats), plain-text tabs pasted from a website, a Chord Coach tab file, a **PDF** of a tab (read exactly, even in fonts where the dashes aren't all the same width), or a **photo/screenshot** of a tab (read with OCR and shown for checking before it's used). **Chord charts** work too: chords over lyrics, ChordPro, or a plain chord list, with an optional strumming pattern ("d  udud  udu") and 6/8 time. Line it up with the video with "Start the tab here" and a tempo setting. A tab or chart with no video plays on its own clock with a little synth, so you can hear it and play it in the game right away.
- **The tab is the answer key**: with an imported tab, Play it checks every picked note on its own against the tab (hammer-ons, pull-offs, slides and bends ride along with the note before them). With a chord chart and a strumming pattern, every down-strum is checked against the charted chord.
- **Sync**: sign in with an emailed link to see the same songs on your phone and computer (Supabase, set in `js/sync-config.js`; table setup in `supabase.sql`). Song names, chords, notes and timings sync, and uploaded videos (up to 50 MB) are copied to a private Supabase Storage bucket so they open on your other devices too.
- **Play along with YouTube**: paste a YouTube link, press **Listen & detect chords**, share the tab's audio and play the video. Chords are detected in your browser as the song plays and shown with diagrams (current and next chord). Songs are saved, so the second time through the chords appear right on cue. You can fix any chord by hand.

## How chord detection works
Everything runs in the browser. For uploaded videos the whole soundtrack is decoded and read in one go, faster than real time, the way chord sites do it (`js/chordtrack.js`):
1. **Find the beat**: the tempo and where each beat falls, from the moments new sound starts.
2. **Work out which notes are sounding**, with the overtones of lower notes taken out (otherwise an open G looks like Bm, and minor chords look major).
3. **Score every major and minor chord on every beat**, with a bonus when the chord's root is the bass note.
4. **Pick the most likely chord sequence for the whole song at once**: chords tend to last a few beats and change on a beat, so one-off blips between chords disappear.
5. **Talking gets no chord**: a voice glides from note to note and only one note sounds at a time, while a strummed chord holds the same 3+ notes for the whole beat. Beats that sound like talking are marked down, so lesson videos don't fill up with stray chords.
6. **Stay in the key**: songs mostly use the 6 chords of one key. After a first pass it works out the key and goes again, keeping out chords that don't belong unless the sound really insists.

For YouTube, chords appear live while the video plays (a quick moment-by-moment guess, `js/detect.js`), and the sound is kept by video time. When you stop listening or the video ends, everything that was heard is read again with the beat-by-beat method above and the chords are replaced with the lined-up version. It works best on songs where the guitar is clear; tutorial videos with a lot of talking may still need a few fixes by hand. `node test/chords.test.mjs` checks it on simulated songs (guitar, bass, drums, a singer, talking).

### Capo songs
Lots of tutorials put a capo on and play easy shapes (G, Cadd9, Em, D with a capo on fret 4 sound like B, E, G#m, F#). The detector hears the chords that *sound*, so each song has a **Capo** setting next to Speed: set it to the video's capo and every name, diagram, neck view and game cue shows the shape you actually play ("C · capo 4 · sounds like E"). After chords are found, if one capo turns the whole song into open beginner shapes, it's switched on automatically, and otherwise suggested ("Easier with capo 4"). The capo syncs with the song.

### Lining a tab up with the video
A tab says which notes come in which order, but players speed up and slow down, so one tempo number drifts off the video. **🎯 Line up the tab** (`js/align.js`) matches every note to the moment it's played: the tab and the video's sound are both turned into a strip of "which pitches sound now" every ~46 ms, and dynamic time warping finds the best way to stretch the tab along the video (between half and double speed, never backwards), first roughly across the whole video, then finely. Each picked note is then snapped onto the pick sound nearest it, and hammer-ons, pull-offs, slides and bends are placed between the picked notes around them. The result is stored on the tab as `map` (beat → seconds), so it syncs, and everything that times the tab (`beatTime` in `tab.js`) follows it. Uploaded videos are read whole; for YouTube, listening records the sound and the tab is lined up when you press Stop. `node test/align.test.mjs` checks it on the Stairway solo played with a drifting tempo.

## How the game listens to you
The game always knows what you should be playing, so it doesn't guess the chord from scratch (`js/hear.js`). It listens for the moment you strum or pick (a sudden jump above the room's background level, which it learns by itself), then looks at the sound *after* that strum only and compares it with what that chord shape, or that exact tab note, sounds like on a guitar, including each string's overtones. A chord counts if it's close to the shape and not closer to another chord in the song (A7 played as plain A is fine). That means a chord still ringing from before, talking, or the wrong chord doesn't score, and your timing comes from the strum itself. `node test/hear.test.mjs` plays simulated guitar into it (right, sloppy and wrong chords, talking, silence, riffs) and checks the verdicts.

## Running it
It's a plain static site with no build step. Open it on GitHub Pages, or run `python3 -m http.server` in this folder and visit http://localhost:8000.
