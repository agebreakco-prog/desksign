# DeskSign

**A walk-in ASL desk in one browser tab.** Two-way American Sign Language and English at a pharmacy counter, clinic desk or any front desk, built on the Sign-Speak API and IRIS 5. No install, no account for the visitor, no server.

- Live demo: https://agebreakco-prog.github.io/desksign/
- Demo video (1:47, narrated in English and signed in ASL by the Sign-Speak API): `docs/video/desksign-demo.mp4`, also linked from the entry
- Built for the IRIS 5 Hackathon (Sign-Speak, December 2026)

## The problem

A Deaf person walks up to a counter. There is no interpreter: booking one takes days, video remote interpreting needs a contract and a setup, and passing notes is slow. For many Deaf people English is a second language, so a written note about a dose, a time or a price is exactly where misunderstandings happen. DeskSign gives any counter a two-way channel in the time it takes to open a web page.

## What it does

| Part | What happens | Sign-Speak API used |
|---|---|---|
| **Live desk** | The visitor signs to the camera and sees their own live captions. Staff speak or type; every reply is signed back by an avatar and also shown as text. | One WebRTC session with `slr` + `asr` + `slg` modalities (IRIS 5 View by default, continuous recognition, Sign Activity Detection, live avatar) |
| **Read-back check** | Before a critical instruction is signed, DeskSign renders the avatar clip, runs that clip back through IRIS 5 Gaze, and compares meaning. A lost number or "not" is flagged risky, and the key words are pinned on a large text card next to the avatar. | `POST /sign/generations` then `POST /sign/translations` |
| **Visitor confirms captions** | Each recognized phrase has Right / Wrong buttons. A correction is sent to Sign-Speak with the segment id. | `POST /feedback` |
| **Phrase board** | 18 pre-rendered, pre-checked clips for General, Pharmacy and Clinic desk. They play instantly, even without a key. | built offline with `tools/build_pack.py` |
| **Video messages** | A signed question recorded at home becomes captions and text; the reply goes back as a signing video with captions, ready to download and send. | `POST /sign/translations` (Gaze), `POST /sign/generations` |
| **Voice for staff (optional)** | The visitor's captions are spoken aloud for staff who are busy at a till. | `POST /audio/speech` |

### Why the read-back check matters

Real results from building the phrase board (avatar clip read back by IRIS 5 Gaze):

| Staff meant | Read back as | DeskSign verdict |
|---|---|---|
| That will be 12 dollars. | That'll be two dollars. | **risky** (12 lost) |
| Your prescription is ready. | What is your purpose? | **check** (key word lost) |
| Do you have any allergies? | Do you have any success? | **check** (key word lost) |
| Take one pill two times a day with food. | Take one or two times a day with food. | **check** (pill lost) |
| Do not drink alcohol with this medicine. | Don't drink alcohol with this medicine. | clear |
| The doctor will see you in 15 minutes. | The doctor will see you in 15 minutes. | clear |

A disagreement does not prove the avatar signed it wrong: either model may be unsure. It does mean that this is the sentence where a second channel (the text card) is worth showing. 12 of 18 phrases read back clear; the other 6 automatically get a text card.

## Try it

1. Open the live demo. It uses a **publishable** demo key with a capped monthly credit budget (Sign-Speak's documented way to call the API from a browser).
2. **Live desk**: keep "Demo signer clip" as the camera source (or pick your camera), press **Open desk**. The sample visitor asks about a prescription; captions appear and lock phrase by phrase. Type a reply such as `Take 2 pills a day. Do not drink alcohol.` and press Enter: the avatar signs it and the key words appear on the text card.
3. **Phrase board**: click any phrase to see the clip, the read-back and the verdict. "That will be 12 dollars" shows the risky case. **Make + check** tests your own sentence.
4. **Video messages**: **Use sample**, then **Translate**; write a reply and **Make signed reply**.

To use your own key: Settings, My own key (kept in session storage only).

## How it is built

```
docs/              GitHub Pages root (the app)
  index.html        four views, settings dialog
  css/app.css       light/dark, high-contrast and large-text modes
  js/api.js         REST client: jobs, polling, base64 media, VTT from segments
  js/live.js        WebRTC session: client secret, SDP offer/answer, trickle ICE, data-channel events
  js/readback.js    the read-back comparison (pure functions)
  js/main.js        UI wiring
  pack/             18 pre-rendered phrase clips + read-back results
tools/
  ss.py             tiny stdlib API client used to build assets
  build_pack.py     renders + reads back the phrase pack
  make_video.py     renders the demo video from real screenshots, Sign-Speak TTS narration and an avatar signing the narration
tests/
  readback.test.mjs node --test (12 cases, including the real API results above)
```

No framework, no build step, no backend. The browser talks to `api.sign-speak.com` directly (the API answers CORS for any origin). The live desk mints a short-lived client secret with the publishable key and opens one WebRTC call carrying the visitor's video, the staff microphone and the avatar video at the same time.

**Read-back comparison** (`js/readback.js`): extracts what must survive translation (digits and number words, negations, units such as pills/mg/minutes, days, names marked with `*stars*` or capitalised mid-sentence), checks each against the read-back, and measures content-word overlap with light stemming and a small synonym list. Verdicts: `clear`, `check` (a key word or unit lost, or low overlap) and `risky` (a number or a negation lost, or a negation added).

Run the tests:

```
node --test tests/
```

Rebuild the phrase pack (needs `SIGN_SPEAK_API_KEY`):

```
python3 tools/build_pack.py
```

## Accessibility

- Nothing relies on sound. State is shown as text and colour.
- Captions are large; Large text and High contrast modes in Settings; respects `prefers-reduced-motion` and dark mode.
- The text card and captions sit below the avatar, not on top of it, so the signing space is never covered.
- Face-to-face mode turns the avatar and the text card upside down, so a tablet can lie flat on the counter between staff and visitor.
- Keyboard: Enter signs typed text, hold Space for manual sign capture, 1-4 switch sections.

## Privacy

No DeskSign server exists. Video and audio go from the browser to the Sign-Speak API only. The conversation stays in the tab until it is downloaded or cleared. The sample signer and all staff clips are Sign-Speak avatars, so no real person's signing is stored in this repository.

## Limits (honest list)

- Machine translation can be wrong. DeskSign is not a replacement for a qualified interpreter in medical, legal or emergency situations; the footer says so.
- The demo key has a monthly credit cap; when it is used up, add your own key.
- The read-back check catches lost numbers, negations and key words. It cannot judge grammar or nuance.

## What is new (built during the hackathon, 2026-12-20 onward)

Everything in this repository: the live desk, the read-back check, the phrase pack, the video message flow, the tests and the demo video. Nothing was reused from earlier projects.

## AI disclosure

Created by AI (Claude, by Anthropic) at Mick Paja's direction: Claude wrote the code, copy and the video script; Mick Paja directed and submitted it (solo entry). All API calls, results and screenshots in this README and the video are real outputs of the Sign-Speak API.

## License

MIT
