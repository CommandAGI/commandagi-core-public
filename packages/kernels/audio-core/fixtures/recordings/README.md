# Real acoustic recordings for the reconstruction's tests

Eight short recordings of acoustic instruments and one of a voice, each free to use by the mark on its source's own page (read on
2026-11-11). Every file here is one channel, 22.05 kHz, 16 bit, 6.6 to 10 s, 2.9 MB together.
`src/reconstruct/recordings.test.ts` reconstructs each and holds the measured figures; `docs/music.md`
§ reconstruction has the table.

No file is commercial music. Do not add one whose recording (not only its composition) is not public domain or CC0
on the source's own page.

## University of Iowa Musical Instrument Samples

Source: https://theremin.music.uiowa.edu/MIS.html (Lawrence Fritts, Electronic Music Studios, University of Iowa).
The page says: "Since 1997, these recordings have been freely available on this website and may be downloaded and
used for any projects, without restrictions." The page also says how they were made: chromatic scales played note
by note, with silence between the notes, in an anechoic chamber (the piano excepted), at 16 bit and 44.1 kHz
until 2011 and at 24 bit and 96 kHz after (the marimba file here is one of those; the piano's files are one note
each). A file's name says its notes, so the true pitches are certain. A note's true start is not written
anywhere: the test reads it from the sound by a rule that uses none of the kernel (the first sample over a tenth of
the file's peak after a silence).

| file | from (under `https://theremin.music.uiowa.edu/sound files/MIS/`) | the edit | the notes |
| --- | --- | --- | --- |
| `iowa-flute-b3-db4.wav` | `Woodwinds/flute/Flute.nonvib.mf.B3B4.aiff` | the first 8.1 s, as played; resampled from 44.1 kHz | B3 C4 C#4 |
| `iowa-cello-arco-c4-eb4.wav` | `Strings/cello/Cello.arco.mf.sulA.C4C5.aiff` | the first four notes, each cut at 2.2 s with a 30 ms fade, the silences between them cut to 0.3 s; resampled | C4 C#4 D4 D#4 |
| `iowa-trumpet-c4-d4.wav` | `Brass/Bbtrumpet/Trumpet.novib.mf.C4B4.aiff` | the first three notes, each cut at 2.6 s with a 30 ms fade, the silences cut to 0.3 s; resampled | C4 C#4 D4 |
| `iowa-marimba-c4-g4.wav` | `Percussion/Marimba/Marimba.yarn.ff.C4B4.aif` | the first eight notes, each cut at 1.05 s with a 30 ms fade, one every 1.1 s; the two channels' mean; resampled from 96 kHz | C4 C#4 D4 D#4 E4 F4 F#4 G4 |
| `iowa-piano-arpeggio-chord.wav` | `Piano_Other/piano/Piano.mf.{C3,G3,C4,E4,G4,C5}.aiff` | **put together from single notes**: C4 E4 G4 C5 one every 0.5 s (each 1.6 s long, 80 ms fade), then C3 G3 C4 E4 G4 struck together at 3.4 s for 3 s; the two channels' mean; resampled | as the edit says |
| `iowa-trio-assembled.wav` | the piano, marimba and flute files above | **put together from single notes**, not an ensemble's performance: piano C3 G3 C3 G3 (one every 2 s, gain 4), marimba C4 E4 G4 E4 F4 A4 G4 D4 (one every 1 s, gain 0.25), flute G4 A4 G4 E4 (one every 2 s, gain 1.2), all from 0.1 s | as the edit says |

Every file was then scaled to a peak of 0.5.

## Two performances

Their notes are not written here (no score was aligned to them), so the test holds only the measures.

| file | source | licence, as the source's page marks it | performer, date | the edit |
| --- | --- | --- | --- | --- |
| `ishizaka-goldberg-aria.wav` | https://commons.wikimedia.org/wiki/File:Kimiko_Ishizaka_-_01_-_Aria.ogg (the Open Goldberg Variations) | `{{cc0}}`: Creative Commons Zero, Public Domain Dedication. The composition (J. S. Bach, BWV 988) is public domain | Kimiko Ishizaka, piano; 2012 | the first 10 s, the channels' mean, 22.05 kHz, a 0.1 s fade at the end, peak 0.7 |
| `marine-band-ravel-septet.wav` | https://commons.wikimedia.org/wiki/File:US_Marine_Band_Introduction_and_Allegro_(Ravel).opus | recording `{{PD-USGov-Military-Marine Corps}}` (a work of the United States Marine Corps); composition `{{PD-old-auto-expired|1937}}` (Ravel, 1905, published 1906) | members of the United States Marine Band (harp, flute, clarinet, two violins, viola, cello); 27 March 2022 | 60 s to 70 s, the channels' mean, 22.05 kHz, a 0.1 s fade at the end, peak 0.7 |

## A voice

The separation's mixtures (`src/separation/mixtures.ts`, `separation.test.ts`) sing with the kernel's line and with
this recording: a trained model hears a person's voice, and the kernel's sung line is not one.

| file | source | licence, as the source's page marks it | performer | the edit |
| --- | --- | --- | --- | --- |
| `makemi-breves-dies-hominis.wav` | https://commons.wikimedia.org/wiki/File:Breves_dies_hominis.ogg | "I, the copyright holder of this work, release this work into the public domain. This applies worldwide." The composition (a 12th–13th century conductus, attributed to Léonin or Pérotin) is public domain | Makemi (the uploader): the page says "performed live and recorded by Makemi". Taken to be one voice: nobody here has listened to it; the kernel's notes find a line between E4 and B4, in a reverberant room | 1 s to 11 s, the channels' mean, a 30 ms fade at each end, 22.05 kHz, peak 0.5 |

The decode of the Ogg Vorbis and Opus files was made with ffmpeg (`-ac 1 -ar 22050 -c:a pcm_s16le`);
the AIFF files were read and resampled by the kernel (`src/dsp/resample.ts`).
