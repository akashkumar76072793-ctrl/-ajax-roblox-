const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');
const run = require('util').promisify(execFile);
const E = process.env, PORT = E.PORT || 3000, OUT = path.join(__dirname, 'renders');
fs.mkdirSync(OUT, { recursive: true });

const MODELS = {
  story: E.STORY_MODEL || 'openai/gpt-4.1-mini',
  image: E.IMAGE_MODEL || 'black-forest-labs/flux-schnell',
  scene: E.SCENE_MODEL || 'black-forest-labs/flux-kontext-pro',
  video: E.VIDEO_MODEL || 'wan-video/wan-2.2-i2v-fast',
  voice: E.VOICE_MODEL || 'minimax/speech-02-turbo',
  music: E.MUSIC_MODEL || 'google/lyria-4',
  sfx: E.SFX_MODEL || 'stability-ai/stable-audio-2.5'
};

async function replicate(url, body) {
  if (!E.REPLICATE_API_TOKEN) throw new Error('REPLICATE_API_TOKEN is missing. Add it to .env and restart.');
  const r = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${E.REPLICATE_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.detail || `Replicate error ${r.status}`);
  return data;
}

async function download(url, file) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !u.hostname.endsWith('replicate.delivery')) throw new Error('Unexpected media URL');
  const r = await fetch(u);
  if (!r.ok) throw new Error('A media file expired or failed to download. Generate it again.');
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return file;
}

async function render({ clips, voice, music, sfx, seconds, ratio }) {
  seconds = Number(seconds);
  if (![10, 15, 30, 60].includes(seconds) || !Array.isArray(clips) || !clips.length || clips.length > 12)
    throw new Error('Invalid render request');
  const [w, h] = ratio === '16:9' ? [1280, 720] : [720, 1280];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ajax-'));
  try {
    const args = [], filters = [], per = seconds / clips.length;
    for (let i = 0; i < clips.length; i++) {
      args.push('-i', await download(clips[i], path.join(tmp, `c${i}.mp4`)));
      filters.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=${per},trim=duration=${per},setpts=PTS-STARTPTS[v${i}]`);
    }
    filters.push(clips.map((_, i) => `[v${i}]`).join('') + `concat=n=${clips.length}:v=1:a=0[v]`);
    const mix = [];
    let n = clips.length;
    for (const [url, vol, loop, name] of [[voice, 1, false, 'voice'], [music, 0.2, true, 'music'], [sfx, 0.35, true, 'sfx']]) {
      if (!url) continue;
      const file = await download(url, path.join(tmp, name));
      let tempo = 1;
      if (name === 'voice') {
        const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
        tempo = Math.min(2, Math.max(1, Number(stdout) / seconds));
      }
      if (loop) args.push('-stream_loop', '-1');
      args.push('-i', file);
      filters.push(`[${n}:a]atempo=${tempo},volume=${vol},apad[a${n}]`);
      mix.push(`[a${n++}]`);
    }
    if (mix.length) filters.push(`${mix.join('')}amix=inputs=${mix.length}:normalize=0,alimiter[a]`);
    const name = `ajax-${Date.now()}.mp4`;
    await run('ffmpeg', [...args, '-filter_complex', filters.join(';'), '-map', '[v]',
      ...(mix.length ? ['-map', '[a]', '-c:a', 'aac'] : []), '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', '-t', String(seconds), path.join(OUT, name)], { maxBuffer: 2e7 });
    return { url: `/renders/${name}` };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mp4': 'video/mp4' };
function send(res, code, data) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); }

http.createServer(async (req, res) => {
  try {
    // Local use only: blocks other websites from spending your API credits.
    if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return send(res, 403, { error: 'Forbidden' });
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST') {
      if (req.headers['content-type'] !== 'application/json') return send(res, 415, { error: 'JSON only' });
      const chunks = []; let size = 0;
      for await (const c of req) { if ((size += c.length) > 8e6) throw new Error('Upload too large'); chunks.push(c); }
      const body = JSON.parse(Buffer.concat(chunks));
      if (url.pathname === '/api/render') return send(res, 200, await render(body));
      if (url.pathname === '/api/predict' && Object.hasOwn(MODELS, body.kind))
        return send(res, 200, await replicate(`https://api.replicate.com/v1/models/${MODELS[body.kind]}/predictions`, { input: body.input }));
    }
    const job = url.pathname.match(/^\/api\/predict\/([a-z0-9]+)$/);
    if (job) return send(res, 200, await replicate(`https://api.replicate.com/v1/predictions/${job[1]}`));
    const file = url.pathname.startsWith('/renders/') ? path.join(OUT, path.basename(url.pathname))
      : path.join(__dirname, 'public', path.basename(url.pathname) || 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, { error: 'Not found' });
    const total = fs.statSync(file).size, range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
    if (start > end) return send(res, 416, { error: 'Bad range' });
    res.writeHead(range ? 206 : 200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': `bytes ${start}-${end}/${total}` }) });
    fs.createReadStream(file, { start, end }).pipe(res);
  } catch (e) { send(res, 500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', () => console.log(`AJAX ROBLOX AI: http://localhost:${PORT}`));
