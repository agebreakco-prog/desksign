#!/usr/bin/env python3
"""Build the offline phrase pack: for each staff phrase, render a signing avatar
clip (POST /sign/generations) and read it back with IRIS 5 Gaze
(POST /sign/translations). Results go to docs/pack/ so the phrase board works
instantly and without a key. Rerun to refresh; existing clips are skipped."""
import json, os, sys, re
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__))
import ss

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'docs', 'pack')
AVATAR, MODEL, BG = 'v2-subject-2', 'slg.2.md', '#F4F1EA'

PACKS = {
    'General': [
        'Hello. How can I help you today?',
        'Please wait here. I will be right back.',
        'Sorry, I did not understand. Can you sign it again, slower?',
        'Please follow me.',
        'The restroom is on the second floor.',
        'Thank you. Have a good day.',
    ],
    'Pharmacy': [
        'Your prescription is ready.',
        'Take one pill two times a day with food.',
        'Do not drink alcohol with this medicine.',
        'Please wait about 10 minutes.',
        'That will be 12 dollars.',
        'Do you have any allergies?',
    ],
    'Clinic desk': [
        'Please show me your insurance card.',
        'Please fill out this form.',
        'The doctor will see you in 15 minutes.',
        'Your next appointment is on Monday at 9 AM.',
        'Do you want an interpreter at your next visit?',
        'Do not eat anything after midnight before the test.',
    ],
}


def slug(t):
    return re.sub(r'[^a-z0-9]+', '-', t.lower()).strip('-')[:48]


def one(args):
    pack, text = args
    sid = slug(text)
    mp4 = os.path.join(OUT, sid + '.mp4')
    meta = os.path.join(OUT, sid + '.json')
    if os.path.exists(meta):
        return json.load(open(meta))
    g = ss.gen(text, mp4, AVATAR, MODEL, BG)
    t = ss.tr(mp4, 'iris.5.gaze', 'json')
    d = {
        'id': sid, 'pack': pack, 'text': text, 'clip': 'pack/' + sid + '.mp4',
        'avatar': AVATAR, 'slg_model': MODEL, 'duration': g['usage']['input_seconds'],
        'readback': t.get('text', ''), 'readback_model': t.get('model'),
        'readback_segments': [{k: s[k] for k in ('start', 'end', 'text')} for s in t.get('segments', [])],
        'confidence': t.get('confidence'),
    }
    json.dump(d, open(meta, 'w'), indent=1)
    return d


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    jobs = [(p, t) for p, ts in PACKS.items() for t in ts]
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(one, jobs))
    index = [{k: d[k] for k in ('id', 'pack', 'text', 'clip', 'duration', 'readback', 'confidence')} for d in res]
    json.dump(index, open(os.path.join(OUT, 'index.json'), 'w'), indent=1)
    for d in res:
        print(f"{d['pack']:12} | {d['text'][:48]:48} | {d['readback']}")
