// Controle da TV LG (webOS) que roda no navegador e fala direto com a TV.
// Nada passa por servidor: o IP e a chave de pareamento ficam so neste aparelho.
(() => {
  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clamp = v => Math.max(0, Math.min(100, Math.round(v)));

  /* ---------- configuracao vinda do link (#ip=...&k=...) ---------- */
  // So aceita IPv4 de rede privada: um link malicioso nao consegue apontar a pagina
  // para um servidor externo e levar a chave da TV.
  const isPrivateIp = v => {
    // forma canonica: sem zero a esquerda (o navegador le "010" como octal = 8)
    if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(v || '')) return false;
    try { if (new URL('https://' + v + '/').hostname !== v) return false; } catch (e) { return false; }
    const o = v.split('.').map(Number);
    if (o.some(n => n > 255)) return false;
    return o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31);
  };
  const keyName = addr => 'tv_key_' + addr; // a chave fica presa ao IP da TV que a emitiu
  if (localStorage.getItem('tv_key')) { // formato antigo: uma chave solta
    const oldIp = localStorage.getItem('tv_ip');
    if (isPrivateIp(oldIp)) localStorage.setItem(keyName(oldIp), localStorage.getItem('tv_key'));
    localStorage.removeItem('tv_key');
  }
  if (location.hash.length > 1) {
    const q = new URLSearchParams(location.hash.slice(1));
    const qip = (q.get('ip') || '').trim(), qk = (q.get('k') || '').trim();
    if (isPrivateIp(qip)) {
      localStorage.setItem('tv_ip', qip);
      if (/^[0-9a-f]{16,64}$/i.test(qk)) localStorage.setItem(keyName(qip), qk);
    }
    history.replaceState(null, '', location.pathname + location.search);
  }

  const APP_NAMES = { 'com.webos.app.home': 'Tela inicial', 'com.webos.app.livetv': 'TV ao vivo' };
  const FAVS = [
    ['netflix', 'Netflix', '#e50914'], ['youtube.leanback.v4', 'YouTube', '#ff0033'], ['amazon', 'Prime Video', '#1399ff'],
    ['globoplaywebos', 'Globoplay', '#fb5a29'], ['com.disney.disneyplus-prod', 'Disney+', '#113ccf'], ['com.wbd.stream', 'HBO Max', '#5b2be0'],
    ['com.apple.appletv', 'Apple TV', '#555555'], ['com.plutotv.app', 'Pluto TV', '#3a3a3a'], ['com.webos.app.livetv', 'TV ao vivo', '#a50034'],
  ];
  const SOUND_NAMES = { tv_speaker: 'Alto-falante da TV', external_arc: 'HDMI ARC', external_optical: 'Óptico', bt_soundbar: 'Bluetooth', tv_external_speaker: 'TV + externo', headphone: 'Fone' };

  /* ---------- cliente webOS (SSAP) ---------- */
  const st = { on: false, volume: null, muted: false, appId: '', apps: {}, inputs: [], sound: '' };
  let ip = isPrivateIp(localStorage.getItem('tv_ip')) ? localStorage.getItem('tv_ip') : '';
  let key = ip ? (localStorage.getItem(keyName(ip)) || '') : '';
  let ws = null, pws = null, nextId = 1, signed = false, flipped = false, ready = false, failCount = 0, retryT = null;
  const pending = {}, subs = {};

  function connect() {
    clearTimeout(retryT);
    if (!ip) { status('noip'); return; }
    if (ws) { const old = ws; ws = null; try { old.close(); } catch (e) {} }
    ready = false; status('connecting');
    let opened = false;
    let sock;
    const sockIp = ip;
    try { sock = new WebSocket('wss://' + sockIp + ':3001'); } catch (e) { status('fail'); return; }
    ws = sock;
    sock.onopen = () => { if (ws !== sock) return; opened = true; failCount = 0; flipped = false; register(); };
    sock.onmessage = ev => { if (ws !== sock || ip !== sockIp) return; let m; try { m = JSON.parse(ev.data); } catch (e) { return; } handle(m, sockIp); };
    sock.onclose = () => {
      if (ws !== sock) return;
      ready = false; st.on = false; render();
      if (pws) { try { pws.close(); } catch (e) {} pws = null; }
      Object.keys(pending).forEach(id => { pending[id].rej(new Error('offline')); delete pending[id]; });
      if (!opened) { failCount++; status('fail'); }
      retryT = setTimeout(connect, opened ? 2000 : Math.min(20000, 3000 * failCount));
    };
  }

  function register() {
    const msg = JSON.parse(JSON.stringify(window.TV_REG));
    if (!signed) {
      const man = msg.payload.manifest; delete man.signatures;
      const sp = (man.signed && man.signed.permissions) || []; delete man.signed;
      man.permissions = Array.from(new Set([...man.permissions, ...sp])).sort();
    }
    if (key) msg.payload['client-key'] = key; else delete msg.payload['client-key'];
    ws.send(JSON.stringify(msg));
  }

  function handle(m, sockIp) {
    if (m.id === 'register_0') {
      if (m.type === 'registered') {
        key = m.payload['client-key']; localStorage.setItem(keyName(sockIp), key); onRegistered();
      } else if (m.type === 'response' && m.payload && m.payload.pairingType) {
        status('pairing');
      } else if (m.type === 'error') {
        // firmware novo recusa o manifesto assinado e o antigo exige; tenta o outro uma vez
        if (!flipped) { flipped = true; signed = !signed; register(); }
        else if (key) { key = ''; localStorage.removeItem(keyName(sockIp)); flipped = false; register(); }
        else status('fail', m.error);
      }
      return;
    }
    const p = pending[m.id];
    if (p) {
      clearTimeout(p.t); delete pending[m.id];
      if (m.type === 'error') p.rej(new Error(m.error || 'erro')); else p.res(m.payload || {});
      return;
    }
    if (subs[m.id] && m.type !== 'error') subs[m.id](m.payload || {});
  }

  function request(uri, payload) {
    return new Promise((res, rej) => {
      if (!ws || ws.readyState !== 1) return rej(new Error('offline'));
      const id = 'r' + (nextId++);
      pending[id] = { res, rej, t: setTimeout(() => { delete pending[id]; rej(new Error('timeout')); }, 8000) };
      ws.send(JSON.stringify({ id, type: 'request', uri: 'ssap://' + uri, payload: payload || {} }));
    });
  }
  function subscribe(uri, cb) {
    const id = 's' + (nextId++); subs[id] = cb;
    ws.send(JSON.stringify({ id, type: 'subscribe', uri: 'ssap://' + uri, payload: {} }));
  }

  function openPointer() {
    request('com.webos.service.networkinput/getPointerInputSocket').then(r => {
      // so abre o canal do cursor se ele for da propria TV
      let u; try { u = new URL(r.socketPath); } catch (e) { return; }
      if (!/^wss?:$/.test(u.protocol) || u.hostname !== ip) return;
      const p = new WebSocket(u.href); pws = p;
      p.onclose = () => { if (pws === p) { pws = null; if (ready) setTimeout(openPointer, 1000); } };
    }).catch(() => { if (ready) setTimeout(openPointer, 2000); });
  }
  function input(msg) { if (pws && pws.readyState === 1) pws.send(msg); }

  function loadApps() {
    request('com.webos.applicationManager/listLaunchPoints').then(p => {
      st.apps = {}; (p.launchPoints || []).forEach(a => { st.apps[a.id] = a.title || a.id; }); render();
    }).catch(() => {});
  }

  function onRegistered() {
    ready = true; st.on = true; status('ready'); render();
    openPointer();
    subscribe('audio/getVolume', p => {
      const v = p.volumeStatus || p;
      if (v.volume != null) st.volume = v.volume;
      if ('muteStatus' in v) st.muted = !!v.muteStatus; else if ('muted' in v) st.muted = !!v.muted; else if ('mute' in v) st.muted = !!v.mute;
      render();
    });
    subscribe('com.webos.applicationManager/getForegroundAppInfo', p => { st.appId = p.appId || ''; render(); });
    subscribe('com.webos.service.apiadapter/audio/getSoundOutput', p => { if (p.soundOutput) { st.sound = p.soundOutput; render(); } });
    loadApps();
    request('tv/getExternalInputList').then(p => { st.inputs = (p.devices || []).map(d => ({ id: d.id, name: d.label || d.id })); render(); }).catch(() => {});
  }

  async function run(a) {
    switch (a.t) {
      case 'btn': return input('type:button\nname:' + a.n + '\n\n');
      case 'move': return input('type:move\ndx:' + a.dx + '\ndy:' + a.dy + '\ndown:0\n\n');
      case 'click': return input('type:click\n\n');
      case 'scroll': return input('type:scroll\ndx:0\ndy:' + a.dy + '\n\n');
      case 'vol':
        if (a.v === 'up') return request('audio/volumeUp');
        if (a.v === 'down') return request('audio/volumeDown');
        return request('audio/setMute', { mute: !st.muted });
      case 'mute': return request('audio/setMute', { mute: !!a.v });
      case 'setvol': return request('audio/setVolume', { volume: clamp(a.v) });
      case 'volrel': return request('audio/setVolume', { volume: clamp((st.volume || 0) + a.d) });
      case 'ch': return request(a.v === 'up' ? 'tv/channelUp' : 'tv/channelDown');
      case 'app':
        if (a.ifNotLive && st.appId === a.id) return;
        await request('system.launcher/launch', { id: a.id });
        if (a.ifNotLive) await sleep(2500);
        return;
      case 'settings': return request('system.launcher/launch', { id: 'com.palm.app.settings' });
      case 'input': return request('tv/switchInput', { inputId: a.id });
      case 'sound': return request('com.webos.service.apiadapter/audio/changeSoundOutput', { output: a.v });
      case 'screen': return request(a.on ? 'com.webos.service.tvpower/power/turnOnScreen' : 'com.webos.service.tvpower/power/turnOffScreen');
      case 'text': return request('com.webos.service.ime/insertText', { text: a.s, replace: 0 });
      case 'enter': return request('com.webos.service.ime/sendEnterKey');
      case 'del': return request('com.webos.service.ime/deleteCharacters', { count: a.n || 1 });
      case 'power': case 'poweroff': return request('system/turnOff');
      case 'poweron': throw new Error('poweron');
    }
  }

  // fila: mantem a ordem dos comandos
  let chain = Promise.resolve();
  function send(a) {
    if (a.t === 'move' || a.t === 'scroll' || a.t === 'click' || a.t === 'btn') { run(a); return; }
    if (!ready) { if (a.t === 'power' || a.t === 'poweron') toast('Para ligar a TV: "Alexa, liga a TV" ou o botão da TV', 'bad'); else toast('TV não conectada', 'bad'); return; }
    chain = chain.then(() => run(a)).catch(err => { if (String(err.message).includes('poweron')) toast('Para ligar: "Alexa, liga a TV"', 'bad'); });
  }

  async function runVoice(text) {
    const [acts, reply] = window.VoiceCmd.parse(text, st.apps);
    if (!acts.length) { toast(reply, 'bad'); return; }
    if (acts[0].t === 'poweron') { toast(ready ? 'A TV já está ligada' : 'Para ligar: "Alexa, liga a TV" ou o botão da TV', ready ? 'ok' : 'bad'); return; }
    if (!ready) { toast('A TV não está conectada', 'bad'); return; }
    toast(reply, 'ok');
    for (let i = 0; i < acts.length; i++) {
      try { await run(acts[i]); } catch (e) { toast('Falhou: ' + reply, 'bad'); return; }
      if (acts[i].t === 'btn' && i < acts.length - 1) await sleep(180);
    }
  }

  /* ---------- interface ---------- */
  function toast(t, kind) {
    const e = $('toast'); e.textContent = t; e.className = 'toast show ' + (kind || '');
    clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('show'), 2400);
  }
  const buzz = () => { if (navigator.vibrate) try { navigator.vibrate(12); } catch (e) {} };

  let setupShownFor = '';
  function status(s, detail) {
    const name = $('appname');
    if (s === 'connecting') name.textContent = 'Conectando na TV...';
    if (s === 'pairing') { name.textContent = 'Aceite o pedido na TV'; toast('Aceite o pedido de conexão que apareceu na TV', 'ok'); }
    if (s === 'ready') { closeSheet('setup'); setupShownFor = ''; }
    if (s === 'fail' || s === 'noip') {
      name.textContent = s === 'noip' ? 'Informe o IP da TV' : 'Sem conexão com a TV';
      $('setupmsg').textContent = detail ? 'A TV recusou: ' + detail : 'Não consegui falar com a TV.';
      if (setupShownFor !== ip) { setupShownFor = ip; openSheet('setup'); }
    }
  }

  let lastApps = '', lastAll = '', lastInputs = '';
  function render() {
    $('dot').classList.toggle('on', st.on);
    if (st.on) $('appname').textContent = APP_NAMES[st.appId] || st.apps[st.appId] || st.appId || 'TV ligada';
    const vol = st.on && st.volume != null ? st.volume : null;
    $('volchip').textContent = vol == null ? '' : (st.muted ? 'Mudo' : 'Vol ' + vol);
    $('volnum').textContent = vol == null ? '-' : vol;
    $('mutebtn').classList.toggle('on', !!st.muted);
    $('soundnow').textContent = st.sound ? 'Agora: ' + (SOUND_NAMES[st.sound] || st.sound) : '';
    const favs = FAVS.filter(f => f[0] in st.apps).map(f => ({ id: f[0], name: f[1], color: f[2] }));
    const a = JSON.stringify(favs);
    if (a !== lastApps) {
      lastApps = a; const box = $('p-apps'); box.innerHTML = '';
      favs.forEach(x => box.appendChild(appBtn(x, true)));
      const more = document.createElement('button'); more.className = 'k'; more.textContent = 'Todos os apps';
      more.onclick = () => { if (!dragged) openSheet('allapps'); }; box.appendChild(more);
    }
    const all = JSON.stringify(st.apps);
    if (all !== lastAll) { lastAll = all; fillAllApps(); }
    const i = JSON.stringify(st.inputs);
    if (i !== lastInputs) {
      lastInputs = i; const g = $('inlist'); g.innerHTML = '';
      st.inputs.forEach(x => {
        const b = document.createElement('button'); b.className = 'k'; b.textContent = x.name;
        b.onclick = () => { send({ t: 'input', id: x.id }); closeSheets(); toast(x.name); };
        g.appendChild(b);
      });
    }
  }
  function appBtn(x, colored) {
    const b = document.createElement('button'); b.className = 'k appk'; b.textContent = x.name;
    if (colored && x.color) b.style.background = x.color;
    b.onclick = () => { if (dragged) return; buzz(); send({ t: 'app', id: x.id }); closeSheets(); toast('Abrindo ' + x.name); };
    return b;
  }
  function fillAllApps() {
    const q = $('appfilter').value.trim().toLowerCase(), g = $('applist'); g.innerHTML = '';
    Object.keys(st.apps).map(id => ({ id, name: st.apps[id] })).sort((x, y) => x.name.localeCompare(y.name))
      .filter(x => !q || x.name.toLowerCase().includes(q)).forEach(x => g.appendChild(appBtn(x, false)));
  }
  $('appfilter').addEventListener('input', fillAllApps);

  /* ---------- faixas roláveis ---------- */
  let dragged = false;
  document.querySelectorAll('.panel').forEach(p => {
    p.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { p.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    let sx = null, sl = 0;
    p.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') { sx = e.clientX; sl = p.scrollLeft; dragged = false; } });
    window.addEventListener('pointermove', e => { if (sx === null) return; const dx = e.clientX - sx; if (Math.abs(dx) > 6) dragged = true; if (dragged) p.scrollLeft = sl - dx; });
    window.addEventListener('pointerup', () => { sx = null; setTimeout(() => { dragged = false; }, 0); });
  });

  /* ---------- botoes ---------- */
  function bind(el, fire) {
    const rep = el.hasAttribute('data-rep'); let t1, t2;
    if (el.closest('.panel') && !rep) { el.addEventListener('click', () => { if (!dragged) { buzz(); fire(); } }); return; }
    const stop = () => { clearTimeout(t1); clearInterval(t2); el.classList.remove('down'); };
    el.addEventListener('pointerdown', e => {
      if (e.button > 0) return; e.preventDefault(); el.classList.add('down'); buzz(); fire();
      if (rep) t1 = setTimeout(() => { t2 = setInterval(fire, 110); }, 400);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(n => el.addEventListener(n, stop));
  }
  document.querySelectorAll('[data-b]').forEach(el => bind(el, () => send({ t: 'btn', n: el.dataset.b })));
  document.querySelectorAll('[data-act]').forEach(el => {
    const act = JSON.parse(el.dataset.act);
    bind(el, () => { send(act); if (el.hasAttribute('data-closeafter')) { closeSheets(); toast(el.textContent); } });
  });

  /* ---------- abas e folhas ---------- */
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
    document.querySelectorAll('.tab').forEach(x => x.classList.toggle('sel', x === t));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('sel', p.id === 'p-' + t.dataset.tab));
  });
  function openSheet(id) {
    $(id).classList.add('show');
    if (id === 'kbd') setTimeout(() => $('txt').focus(), 60);
    if (id === 'allapps') { $('appfilter').value = ''; fillAllApps(); }
    if (id === 'setup') $('tvip').value = ip;
  }
  function closeSheet(id) { $(id).classList.remove('show'); }
  function closeSheets() { document.querySelectorAll('.sheet').forEach(s => s.classList.remove('show')); }
  const sheetOpen = () => !!document.querySelector('.sheet.show');
  document.querySelectorAll('[data-sheet]').forEach(el => el.addEventListener('click', () => { if (!dragged) openSheet(el.dataset.sheet); }));
  document.querySelectorAll('[data-close]').forEach(el => el.onclick = closeSheets);
  document.querySelectorAll('.sheet').forEach(s => s.addEventListener('pointerdown', e => { if (e.target === s) closeSheets(); }));
  $('sendtxt').onclick = () => { const v = $('txt').value; if (v) { send({ t: 'text', s: v }); $('txt').value = ''; toast('Texto enviado', 'ok'); } };
  $('txt').addEventListener('keydown', e => { if (e.key === 'Enter') { $('sendtxt').onclick(); send({ t: 'enter' }); } });

  // conexao: autorizar o certificado da TV e trocar IP
  function saveIp() {
    const v = $('tvip').value.trim();
    if (!v || v === ip) return true;
    if (!isPrivateIp(v)) { toast('IP inválido. Use o IP da TV na rede de casa (ex: 192.168.15.62)', 'bad'); return false; }
    if (ws) { const old = ws; ws = null; try { old.close(); } catch (e) {} }
    if (pws) { try { pws.close(); } catch (e) {} pws = null; }
    ready = false; st.on = false;
    ip = v; localStorage.setItem('tv_ip', ip); key = localStorage.getItem(keyName(ip)) || ''; setupShownFor = '';
    return true;
  }
  $('authtv').onclick = () => { if (!saveIp() || !ip) return; window.open(new URL('https://' + ip + ':3001/').href, '_blank', 'noopener'); };
  $('retry').onclick = () => { if (!saveIp()) return; failCount = 0; connect(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !ready) { failCount = 0; connect(); } });

  /* ---------- touchpad ---------- */
  const pad = $('pad'), sensEl = $('sens');
  let SENS = parseFloat(localStorage.getItem('sens') || '1.5');
  sensEl.value = SENS;
  sensEl.addEventListener('input', () => { SENS = parseFloat(sensEl.value); localStorage.setItem('sens', SENS); });
  ['pointerdown', 'pointermove', 'pointerup'].forEach(n => document.querySelector('.pad .tools').addEventListener(n, e => e.stopPropagation()));
  const pts = {}; const acc = { x: 0, y: 0, s: 0 }; let start = null, moved = 0, raf = false;
  function flush() {
    raf = false;
    if (acc.x || acc.y) { send({ t: 'move', dx: Math.round(acc.x), dy: Math.round(acc.y) }); acc.x = acc.y = 0; }
    if (Math.abs(acc.s) >= 1) { send({ t: 'scroll', dy: Math.round(acc.s) }); acc.s = 0; }
  }
  const sched = () => { if (!raf) { raf = true; requestAnimationFrame(flush); } };
  function addMove(dx, dy) { const f = SENS * (1 + Math.min(Math.hypot(dx, dy) / 14, 2.2)); acc.x += dx * f; acc.y += dy * f; sched(); }
  function ripple(x, y) {
    const r = document.createElement('div'), b = pad.getBoundingClientRect();
    r.className = 'ripple'; r.style.left = (x - b.left) + 'px'; r.style.top = (y - b.top) + 'px';
    pad.appendChild(r); setTimeout(() => r.remove(), 400);
  }
  pad.addEventListener('pointerdown', e => {
    if (document.pointerLockElement === pad) return;
    pad.setPointerCapture(e.pointerId); pts[e.pointerId] = { x: e.clientX, y: e.clientY }; pad.classList.add('act');
    if (Object.keys(pts).length === 1) { start = { t: Date.now() }; moved = 0; }
  });
  pad.addEventListener('pointermove', e => {
    if (document.pointerLockElement === pad) return;
    const p = pts[e.pointerId]; if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    const n = Object.keys(pts).length;
    if (n === 1) addMove(dx, dy); else { acc.s += dy / (n * 3.5); sched(); }
  });
  function padUp(e) {
    if (document.pointerLockElement === pad) return;
    const n = Object.keys(pts).length; delete pts[e.pointerId];
    if (n === 1 && start && e.type === 'pointerup' && moved < 12 && Date.now() - start.t < 320) { send({ t: 'click' }); buzz(); ripple(e.clientX, e.clientY); }
    if (!Object.keys(pts).length) { pad.classList.remove('act'); start = null; }
  }
  pad.addEventListener('pointerup', padUp); pad.addEventListener('pointercancel', padUp);
  pad.addEventListener('wheel', e => { e.preventDefault(); acc.s += -e.deltaY / 25; sched(); }, { passive: false });
  if (matchMedia('(pointer:fine)').matches && pad.requestPointerLock) { $('lockbtn').hidden = false; $('lockbtn').onclick = () => pad.requestPointerLock(); }
  document.addEventListener('pointerlockchange', () => {
    const on = document.pointerLockElement === pad; pad.classList.toggle('locked', on);
    $('padhint').innerHTML = on ? 'Modo mouse ligado<br>Clique esquerdo = clicar · direito = voltar · Esc sai' : 'Arraste para mover o cursor<br>Toque para clicar · dois dedos para rolar';
  });
  document.addEventListener('mousemove', e => { if (document.pointerLockElement === pad) addMove(e.movementX * .7, e.movementY * .7); });
  document.addEventListener('mousedown', e => { if (document.pointerLockElement !== pad) return; if (e.button === 0) send({ t: 'click' }); else if (e.button === 2) send({ t: 'btn', n: 'BACK' }); });
  pad.addEventListener('contextmenu', e => e.preventDefault());

  /* ---------- voz ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, listening = false, always = localStorage.getItem('always') === '1', wantListen = false;
  const WAKE = /^\s*(tv|tevê|teve|tvê|televisão|controle)[\s,.!]*/i;
  const voiceProblem = () => !SR ? 'Este navegador não tem reconhecimento de voz (use o Chrome).' : '';
  $('voicewhy').textContent = voiceProblem();
  function setAlways(v) {
    always = v; localStorage.setItem('always', v ? '1' : '0');
    $('alwaysbtn').textContent = 'Ouvir sempre: ' + (v ? 'sim' : 'não'); $('alwaysbtn').classList.toggle('on', v);
    if (v) startListen(); else stopListen();
  }
  function openVoiceSheet(why) {
    $('voicehint').textContent = (why ? why + ' ' : '') + 'Toque no campo abaixo e fale pelo microfone do teclado, ou digite o comando.';
    openSheet('voicesheet'); setTimeout(() => $('cmd').focus(), 80);
  }
  function runCmd() { const v = $('cmd').value.trim(); if (v) { $('cmd').value = ''; closeSheets(); runVoice(v); } }
  $('runcmd').onclick = runCmd;
  $('cmd').addEventListener('keydown', e => { if (e.key === 'Enter') runCmd(); });
  $('alwaysbtn').onclick = () => { if (dragged) return; if (!always && voiceProblem()) { openVoiceSheet(voiceProblem()); return; } setAlways(!always); };
  function bubble(t) { const b = $('bubble'); if (t) { b.textContent = t; b.classList.add('show'); } else b.classList.remove('show'); }
  const micUi = () => $('mic').classList.toggle('listen', listening);
  function startListen() {
    if (voiceProblem()) { openVoiceSheet(voiceProblem()); return; }
    if (listening) return;
    wantListen = true;
    rec = new SR(); rec.lang = 'pt-BR'; rec.interimResults = true; rec.continuous = always; rec.maxAlternatives = 1;
    rec.onstart = () => { listening = true; micUi(); if (!always) bubble('Pode falar...'); };
    rec.onresult = e => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]; let txt = r[0].transcript.trim();
        if (always) { if (!WAKE.test(txt)) { if (r.isFinal) bubble(''); continue; } txt = txt.replace(WAKE, ''); }
        if (r.isFinal) { bubble(''); if (txt) runVoice(txt); } else bubble(txt + '...');
      }
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast('Microfone bloqueado. Libere nas permissões do site.', 'bad'); wantListen = false; if (always) setAlways(false); openVoiceSheet(''); }
      else if (e.error === 'no-speech' && !always) toast('Não ouvi nada', 'bad');
      else if (e.error === 'network') toast('Sem internet para reconhecer a voz', 'bad');
    };
    rec.onend = () => { listening = false; micUi(); bubble(''); if (always && wantListen) setTimeout(startListen, 250); };
    try { rec.start(); } catch (err) { listening = false; micUi(); }
  }
  function stopListen() { wantListen = false; if (rec) try { rec.stop(); } catch (e) {} listening = false; micUi(); bubble(''); }
  $('mic').onclick = () => { if (listening && !always) stopListen(); else if (listening && always) setAlways(false); else startListen(); };
  if (always && !voiceProblem()) setAlways(true); else setAlways(false);

  /* ---------- teclado fisico (PC) ---------- */
  let playing = true;
  const KEYS = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Enter: 'ENTER', Backspace: 'BACK', Escape: 'BACK', h: 'HOME', Home: 'HOME' };
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') { if (e.key === 'Escape') closeSheets(); return; }
    if (sheetOpen()) { if (e.key === 'Escape') closeSheets(); return; }
    if (document.pointerLockElement === pad && e.key === 'Escape') return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; let used = true;
    if (KEYS[k]) send({ t: 'btn', n: KEYS[k] });
    else if (k === '+' || k === '=') send({ t: 'vol', v: 'up' });
    else if (k === '-') send({ t: 'vol', v: 'down' });
    else if (k === 'm') send({ t: 'vol', v: 'mute' });
    else if (k === 'PageUp') send({ t: 'ch', v: 'up' });
    else if (k === 'PageDown') send({ t: 'ch', v: 'down' });
    else if (k === ' ') { playing = !playing; send({ t: 'btn', n: playing ? 'PLAY' : 'PAUSE' }); }
    else if (/^[0-9]$/.test(k)) send({ t: 'btn', n: k });
    else if (k === 'v') { if (!e.repeat) $('mic').onclick(); }
    else used = false;
    if (used) e.preventDefault();
  });

  connect();
})();
