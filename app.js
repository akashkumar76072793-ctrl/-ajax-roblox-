const $ = id => document.getElementById(id);
const S = { character: null, scenes: [] };
const say = t => $('status').textContent = t;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
async function gen(kind, input) {
  let p = await api('/api/predict', { kind, input });
  while (p.status === 'starting' || p.status === 'processing') { await sleep(3000); p = await api('/api/predict/' + p.id); }
  if (p.status !== 'succeeded') throw new Error(p.error || 'Generation ' + p.status);
  return p.output;
}
const first = o => Array.isArray(o) ? o[0] : o;
const style = 'original blocky 3D toy-style game world, cartoon render, vivid neon lighting';
function media(box, tag, src) {
  const el = document.createElement(tag); el.src = src; el.controls = true; el.playsInline = true;
  if (tag === 'img') el.alt = 'Generated image';
  box.append(el);
}
const count = () => Number($('seconds').value) / 5;
const animate = async (image, prompt) => first(await gen('video', { image, prompt, num_frames: 81, frames_per_second: 16, resolution: '720p' }));
function setCharacter(url) { S.character = url; S.scenes.forEach(s => { s.clip = s.image = null; }); $('charOut').replaceChildren(); media($('charOut'), 'img', url); draw(); }

function draw() {
  $('scenes').replaceChildren(...S.scenes.map((s, i) => {
    const d = document.createElement('div'); d.className = 'scene';
    for (const [key, name] of [['visual', 'What we see'], ['narration', 'Narration']]) {
      const l = document.createElement('label'), t = document.createElement('textarea');
      l.textContent = `Scene ${i + 1}: ${name}`; t.value = s[key];
      t.oninput = () => { s[key] = t.value; if (key === 'visual') s.clip = s.image = null; };
      l.append(t); d.append(l);
    }
    if (s.clip) media(d, 'video', s.clip); else if (s.image) media(d, 'img', s.image);
    return d;
  }));
}

const actions = {
  async character() {
    say('Creating your character…');
    setCharacter(first(await gen('image', { prompt: `Full body character: ${$('hero').value}. ${style}`, aspect_ratio: $('ratio').value })));
  },
  async story() {
    if (!$('idea').value.trim()) throw new Error('Type a story idea first.');
    say('Writing your story…');
    const n = count(), lang = $('lang').value;
    const out = await gen('story', { prompt: `Write a family-friendly cartoon story about: ${$('idea').value}. Hero: ${$('hero').value}. Return only a JSON array of exactly ${n} objects with "visual" (English, one sentence describing action and camera) and "narration" (${lang === 'Hindi' ? 'Hindi in Devanagari' : 'English'}, at most 10 words).` });
    const text = [].concat(out).join('');
    S.scenes = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)).slice(0, n);
    draw();
  },
  async scenes() {
    if (S.scenes.length !== count()) throw new Error('Press “Write story” for this video length first.');
    if (!S.character) await actions.character();
    for (const [i, s] of S.scenes.entries()) {
      if (s.clip && s.ratio === $('ratio').value) continue;
      say(`Scene ${i + 1} of ${S.scenes.length}: drawing…`);
      s.image = first(await gen('scene', { input_image: S.character, prompt: `Keep the same character. New scene: ${s.visual}. ${style}`, aspect_ratio: $('ratio').value }));
      draw();
      say(`Scene ${i + 1} of ${S.scenes.length}: animating…`);
      s.clip = await animate(s.image, s.visual); s.ratio = $('ratio').value; draw();
    }
  },
  async animate() {
    if (!S.character) throw new Error('Create or upload an image first.');
    say('Animating your image…');
    const clip = await animate(S.character, $('idea').value || 'the character waves, gentle camera push-in');
    $('result').replaceChildren(); media($('result'), 'video', clip); link(clip);
  },
  async final() {
    if (!S.scenes.length || S.scenes.some(s => !s.clip || s.ratio !== $('ratio').value)) throw new Error('Generate the scene videos for this format first.');
    const seconds = Number($('seconds').value);
    if (S.scenes.length !== count()) throw new Error('Length changed. Write the story again.');
    say('Recording voiceover…');
    const voice = first(await gen('voice', { text: S.scenes.map(s => s.narration).join(' '), language_boost: $('lang').value, voice_id: 'Friendly_Person' }));
    let music, sfx;
    if ($('music').checked) { say('Composing music…'); music = first(await gen('music', { prompt: 'Upbeat playful video game adventure music. Instrumental only, no vocals.' })); }
    if ($('sfx').checked) { say('Making sound effects…'); sfx = first(await gen('sfx', { prompt: 'Cartoon game sound effects: jumps, whooshes, coin pickups. No music.', duration: 10 })); }
    say('Editing your video…');
    const { id } = await api('/api/render', { clips: S.scenes.map(s => s.clip), voice, music, sfx, seconds, ratio: $('ratio').value });
    let job = { status: 'processing' };
    while (job.status === 'processing') { await sleep(4000); job = await api('/api/render/' + id); }
    if (job.status === 'failed') throw new Error(job.error);
    const url = job.url;
    $('result').replaceChildren(); media($('result'), 'video', url); link(url);
  }
};
function link(url) {
  const a = document.createElement('a'); a.className = 'dl'; a.href = url; a.download = 'ajax-video.mp4';
  a.target = '_blank'; a.textContent = 'Download video'; $('result').append(document.createElement('br'), a);
}
const lock = on => document.querySelectorAll('button,select,input,textarea').forEach(e => e.disabled = on);
document.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
  lock(true);
  try { await actions[b.dataset.act](); say('Done'); }
  catch (e) { say(e.message); }
  lock(false);
});
$('upload').onchange = async e => {
  try {
    const img = await createImageBitmap(e.target.files[0]), k = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    setCharacter(c.toDataURL('image/jpeg', .85));
  } catch { say('That file could not be read as an image.'); }
};
