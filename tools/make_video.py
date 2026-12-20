#!/usr/bin/env python3
"""Render the DeskSign demo video with code only.

- Slides: real screenshots of the running app (video/shots/*.jpg) laid out with PIL.
- Narration: Sign-Speak text-to-speech (POST /audio/speech), one clip per line.
- ASL: the same narration, timed to the speech, rendered by the Sign-Speak avatar
  (POST /sign/generations with timed segments) and shown picture-in-picture.
- ffmpeg (Windows build via WSL here) assembles everything.
"""
import json, os, subprocess, sys, textwrap, urllib.request
from PIL import Image, ImageDraw, ImageFont, ImageFilter

sys.path.insert(0, os.path.dirname(__file__))
import ss

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..')
V = os.path.join(ROOT, 'video')
BUILD = os.path.join(V, 'build')
SHOTS = os.path.join(V, 'shots')
FF = os.environ.get('FFMPEG', '/mnt/c/ProgramData/chocolatey/bin/ffmpeg.exe')
FP = FF.replace('ffmpeg.exe', 'ffprobe.exe')
W, H, FPS = 1920, 1080, 30
GAP = 0.6  # silence after each line

FT = '/mnt/c/Windows/Fonts/'
def font(name, size):
    for n in (name, 'segoeui.ttf', 'arial.ttf'):
        try:
            return ImageFont.truetype(FT + n, size)
        except OSError:
            pass
    return ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', size)

F_TITLE = font('segoeuib.ttf', 120)
F_SUB = font('segoeui.ttf', 46)
F_HEAD = font('segoeuib.ttf', 40)
F_CAP = font('segoeuisb.ttf', 40)
F_SMALL = font('segoeui.ttf', 26)
F_BIG = font('segoeuib.ttf', 64)

BG = (15, 20, 32)
ACC = (31, 79, 216)
YEL = (255, 225, 77)

URL = 'agebreakco-prog.github.io/desksign'

SCENES = [
    {'kind': 'title', 'lines': [
        'DeskSign is a walk-in sign language desk in one browser tab, built on the Sign-Speak API.']},
    {'kind': 'problem', 'title': 'The problem', 'lines': [
        'A Deaf customer walks up to a pharmacy counter. There is no interpreter, and passing notes is slow.',
        'For many Deaf people English is a second language, so a dose, a time or a price is exactly where mistakes happen.']},
    {'kind': 'shot', 'img': 'live.jpg', 'title': 'Live desk: one real-time session, three directions', 'lines': [
        'DeskSign opens one real-time session that carries three things at once.',
        'The visitor signs to the camera, and IRIS 5 captions it live, with Sign Activity Detection, so nobody presses a button.',
        'Staff speak or type. The avatar signs every reply, and the key words stay on a large card below it.']},
    {'kind': 'shot', 'img': 'log.jpg', 'title': 'The visitor confirms every caption', 'lines': [
        'Every caption has Right and Wrong buttons. The visitor confirms or corrects what they meant, and the correction goes back to Sign-Speak as feedback.']},
    {'kind': 'shot', 'img': 'board.jpg', 'title': 'Read-back check: avatar clip, read back by IRIS 5 Gaze', 'lines': [
        'The new idea is the read-back check. Before a critical instruction is signed, DeskSign renders the avatar clip and reads it back with IRIS 5 Gaze.',
        'Here, twelve dollars came back as two dollars. The sentence is flagged as risky, and the price is pinned on the text card.',
        'Of eighteen counter phrases, twelve read back clean. The other six get a text card automatically.']},
    {'kind': 'shot', 'img': 'msg.jpg', 'title': 'Video messages, both ways', 'lines': [
        'A visitor can also send a signed question from home. DeskSign turns it into captions and text.',
        'The reply goes back as a signing video with captions, checked the same way. Here the read-back lost the words one tablet, so they are shown on the card.']},
    {'kind': 'points', 'title': 'Built for the counter', 'points': [
        'Nothing relies on sound', 'Large text and high contrast modes', 'Face-to-face mode for a tablet lying flat',
        'No server: media goes only to the Sign-Speak API', 'Visitor corrections sent as feedback'], 'lines': [
        'Nothing relies on sound. There is a large text mode, a high contrast mode, and a face-to-face mode for a tablet on the counter.',
        'There is no server. Video goes only from the browser to the Sign-Speak API.']},
    {'kind': 'end', 'lines': [
        'DeskSign is open source and live on GitHub Pages. This narration was spoken and signed by the Sign-Speak API.']},
]


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(' '.join(cmd[:6]) + '\n' + r.stderr[-2000:])
    return r.stdout


def win(p):  # ffmpeg.exe needs Windows paths
    return subprocess.run(['wslpath', '-w', p], capture_output=True, text=True).stdout.strip() if FF.endswith('.exe') else p


def duration(p):
    return float(run([FP, '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', win(p)]).strip())


def tts_all():
    """Speak every line; cache mp3s. Returns a list of (scene_idx, line, start, end)."""
    timeline, t = [], 0.6
    for si, sc in enumerate(SCENES):
        for li, line in enumerate(sc['lines']):
            mp3 = os.path.join(BUILD, f'tts_{si}_{li}.mp3')
            if not os.path.exists(mp3):
                audio = ss.req('POST', '/audio/speech', {'input': line, 'voice': 'default-female'})
                open(mp3, 'wb').write(audio)
            d = duration(mp3)
            timeline.append({'scene': si, 'line': line, 'mp3': mp3, 'start': round(t, 3), 'end': round(t + d, 3)})
            t += d + GAP
        t += 0.4
    return timeline, t + 0.8


def wrap(draw, text, fnt, width):
    words, lines, cur = text.split(), [], ''
    for w in words:
        test = (cur + ' ' + w).strip()
        if draw.textlength(test, font=fnt) <= width:
            cur = test
        else:
            lines.append(cur); cur = w
    if cur:
        lines.append(cur)
    return lines


def base():
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    for y in range(H):  # soft vertical gradient
        c = int(8 * y / H)
        d.line([(0, y), (W, y)], fill=(BG[0] + c, BG[1] + c, BG[2] + c * 2))
    return im


def logo(d, x, y, s=1.0):
    d.rounded_rectangle([x, y, x + 56 * s, y + 56 * s], radius=int(12 * s), fill=ACC)
    d.text((x + 72 * s, y + 4 * s), 'DeskSign', font=font('segoeuib.ttf', int(38 * s)), fill='white')


AV_BOX = (1450, 150, 1870, 462)  # picture-in-picture avatar area (420 x 312)


def slide(sc, caption):
    im = base()
    d = ImageDraw.Draw(im)
    logo(d, 50, 36, 0.8)
    kind = sc['kind']
    if kind in ('title', 'end'):
        d.text((120, 300), 'DeskSign', font=F_TITLE, fill='white')
        d.text((124, 450), 'A walk-in ASL desk in one browser tab', font=F_SUB, fill=(200, 210, 230))
        if kind == 'end':
            d.text((124, 540), URL, font=F_BIG, fill=YEL)
            d.text((124, 630), 'IRIS 5 Hackathon, December 2026  |  Mick Paja  |  built with AI coding assistance', font=F_SMALL, fill=(170, 180, 200))
        else:
            d.text((124, 540), 'Built on the Sign-Speak API: IRIS 5 recognition, signing avatar, speech', font=F_SMALL, fill=(170, 180, 200))
    elif kind == 'problem':
        d.text((120, 170), sc['title'], font=F_HEAD, fill=YEL)
        y = 260
        for t in ['No interpreter at the counter', 'Notes are slow', 'English is often a second language',
                  'Doses, times and prices are where mistakes happen']:
            d.ellipse([124, y + 22, 140, y + 38], fill=YEL)
            d.text((170, y), t, font=F_SUB, fill='white'); y += 90
    elif kind == 'points':
        d.text((120, 170), sc['title'], font=F_HEAD, fill=YEL)
        y = 260
        for t in sc['points']:
            d.ellipse([124, y + 22, 140, y + 38], fill=YEL)
            d.text((170, y), t, font=F_SUB, fill='white'); y += 86
    else:
        d.text((50, 108), sc['title'], font=F_HEAD, fill=YEL)
        shot = Image.open(os.path.join(SHOTS, sc['img'])).convert('RGB')
        sw = 1360; sh = int(shot.height * sw / shot.width)
        shot = shot.resize((sw, sh), Image.LANCZOS)
        sh_mask = Image.new('L', (sw, sh), 0)
        ImageDraw.Draw(sh_mask).rounded_rectangle([0, 0, sw, sh], radius=18, fill=255)
        shadow = Image.new('RGBA', (sw + 40, sh + 40), (0, 0, 0, 0))
        ImageDraw.Draw(shadow).rounded_rectangle([20, 20, sw + 20, sh + 20], radius=18, fill=(0, 0, 0, 160))
        shadow = shadow.filter(ImageFilter.GaussianBlur(14))
        im.paste(shadow, (30, 150), shadow)
        im.paste(shot, (50, 170), sh_mask)
        d.text((50, 170 + sh + 14), 'Real screenshot of the running app', font=F_SMALL, fill=(150, 160, 180))
    # avatar frame + label
    x0, y0, x1, y1 = AV_BOX
    d.rounded_rectangle([x0 - 6, y0 - 6, x1 + 6, y1 + 6], radius=16, outline=(90, 110, 160), width=3)
    d.text((x0, y1 + 14), 'ASL narration', font=F_SMALL, fill=(200, 210, 230))
    d.text((x0, y1 + 46), 'Sign-Speak avatar', font=F_SMALL, fill=(150, 160, 180))
    # caption band
    if caption:
        lines = wrap(d, caption, F_CAP, 1760)[:3]
        top = 1040 - 56 * len(lines) - 20
        d.rounded_rectangle([60, top - 10, 1860, 1050], radius=16, fill=(0, 0, 0))
        for i, ln in enumerate(lines):
            d.text((90, top + i * 56), ln, font=F_CAP, fill='white')
    return im


def main():
    os.makedirs(BUILD, exist_ok=True)
    timeline, total = tts_all()
    json.dump(timeline, open(os.path.join(BUILD, 'timeline.json'), 'w'), indent=1)
    print(f'narration {total:.1f}s, {len(timeline)} lines')

    # ASL avatar for the whole narration, timed to the speech.
    av = os.path.join(BUILD, 'avatar.mp4')
    if not os.path.exists(av):
        body = {'model': 'slg.2.md', 'avatar': 'v2-subject-2', 'background': 'solid', 'background_color': '#F4F1EA',
                'input': {'segments': [{'start': x['start'], 'end': x['end'], 'text': x['line']} for x in timeline]}}
        job = ss.wait('sign/generations', ss.req('POST', '/sign/generations', body), every=5, limit=1800)
        if job['status'] != 'completed':
            raise SystemExit(json.dumps(job)[:800])
        with urllib.request.urlopen(job['output']['url'], timeout=600) as r, open(av, 'wb') as f:
            f.write(r.read())
        json.dump({k: job.get(k) for k in ('id', 'usage', 'model')}, open(os.path.join(BUILD, 'avatar.json'), 'w'))
    print('avatar', duration(av))

    # Slides: one image per narration line (caption = that line); title for gaps.
    concat = []
    prev_end = 0.0
    for i, x in enumerate(timeline):
        sc = SCENES[x['scene']]
        nxt = timeline[i + 1]['start'] if i + 1 < len(timeline) else total
        start = prev_end
        png = os.path.join(BUILD, f'slide_{i:02d}.png')
        slide(sc, x['line']).save(png)
        concat.append((png, nxt - start))
        prev_end = nxt
    lst = os.path.join(BUILD, 'slides.txt')
    with open(lst, 'w') as f:
        for png, dur in concat:
            f.write(f"file '{win(png)}'\nduration {dur:.3f}\n")
        f.write(f"file '{win(concat[-1][0])}'\n")

    # Narration track: each mp3 placed at its start time.
    inputs, filt = [], []
    for i, x in enumerate(timeline):
        inputs += ['-i', win(x['mp3'])]
        ms = int(x['start'] * 1000)
        filt.append(f'[{i}:a]adelay={ms}|{ms},aresample=48000[a{i}]')
    mix = ''.join(f'[a{i}]' for i in range(len(timeline)))
    filt.append(f'{mix}amix=inputs={len(timeline)}:normalize=0,apad,atrim=0:{total:.3f}[aout]')
    wav = os.path.join(BUILD, 'narration.wav')
    run([FF, '-y', '-loglevel', 'error', *inputs, '-filter_complex', ';'.join(filt), '-map', '[aout]', '-ac', '2', win(wav)])

    x0, y0, x1, y1 = AV_BOX
    out = os.path.join(V, 'desksign-demo.mp4')
    run([FF, '-y', '-loglevel', 'error',
         '-f', 'concat', '-safe', '0', '-i', win(lst),
         '-i', win(av), '-i', win(wav),
         '-filter_complex',
         f'[0:v]fps={FPS},scale={W}:{H},format=yuv420p[bg];'
         f'[1:v]fps={FPS},scale={x1 - x0}:{y1 - y0}:force_original_aspect_ratio=increase,crop={x1 - x0}:{y1 - y0}[av];'
         f'[bg][av]overlay={x0}:{y0}:eof_action=pass,format=yuv420p[v]',
         '-map', '[v]', '-map', '2:a', '-t', f'{total:.3f}',
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
         win(out)])
    print('wrote', out, duration(out))


if __name__ == '__main__':
    main()
