// Interpreta comandos de voz em portugues e devolve acoes para a TV.
// Mesmo formato de acao usado pelos botoes da pagina (t=btn, t=app, ...).
(function () {
  const NUM = {
    zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7,
    oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14,
    quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20,
    trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80,
    noventa: 90, cem: 100,
  };
  const NAV = {
    cima: 'UP', sobe: 'UP', subir: 'UP', baixo: 'DOWN', desce: 'DOWN', descer: 'DOWN',
    esquerda: 'LEFT', direita: 'RIGHT',
    ok: 'ENTER', seleciona: 'ENTER', selecionar: 'ENTER', confirma: 'ENTER', confirmar: 'ENTER',
    enter: 'ENTER', clica: 'ENTER', clicar: 'ENTER', aperta: 'ENTER', escolhe: 'ENTER',
    voltar: 'BACK', volta: 'BACK', retornar: 'BACK', inicio: 'HOME', home: 'HOME',
    sair: 'EXIT', sai: 'EXIT', fecha: 'EXIT', fechar: 'EXIT',
  };
  const NAV_LABEL = { UP: 'cima', DOWN: 'baixo', LEFT: 'esquerda', RIGHT: 'direita', ENTER: 'OK', BACK: 'voltar', HOME: 'início', EXIT: 'sair' };
  const APP_ALIASES = [
    [['netflix', 'netflis', 'netiflix'], 'netflix'],
    [['youtube', 'you tube', 'iutube', 'yutube'], 'youtube.leanback.v4'],
    [['prime video', 'prime', 'amazon'], 'amazon'],
    [['globoplay', 'globo play', 'globo'], 'globoplaywebos'],
    [['disney', 'disney plus', 'disney mais'], 'com.disney.disneyplus-prod'],
    [['hbo', 'max', 'hbo max'], 'com.wbd.stream'],
    [['apple tv'], 'com.apple.appletv'],
    [['apple music'], 'com.apple.applemusic'],
    [['pluto'], 'com.plutotv.app'],
    [['crunchyroll', 'crunchy'], 'com.crunchyroll.webapp'],
    [['twitch'], 'tv.twitch.tv.starshot.lg'],
    [['xbox'], 'com.microsoft.xbox'],
    [['mercado play'], 'com.mercadolibre.mercadoplay'],
    [['spotify'], 'spotify-beehive'],
    [['navegador', 'internet', 'browser'], 'com.webos.app.browser'],
    [['tv ao vivo', 'tv aberta', 'canais', 'televisao aberta'], 'com.webos.app.livetv'],
    [['configuracoes', 'configuracao'], 'com.palm.app.settings'],
    [['galeria'], 'com.webos.app.lifeonscreen'],
    [['alexa'], 'amazon.alexa.view'],
  ];
  const SOUND = [
    [['bluetooth', 'fone bluetooth', 'caixa bluetooth'], 'bt_soundbar', 'Bluetooth'],
    [['soundbar', 'home theater', 'arc', 'hdmi arc'], 'external_arc', 'HDMI ARC'],
    [['optico', 'otico', 'optica'], 'external_optical', 'óptico'],
    [['alto falante', 'auto falante', 'caixa da tv', 'som da tv'], 'tv_speaker', 'alto-falante da TV'],
  ];

  function norm(t) {
    t = String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return t.replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function wordsToNumbers(t) {
    const toks = t.split(' '), out = [];
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (w in NUM) {
        let v = NUM[w];
        if (v >= 20 && toks[i + 1] === 'e' && (toks[i + 2] in NUM) && NUM[toks[i + 2]] < 10) { v += NUM[toks[i + 2]]; i += 2; }
        out.push(String(v));
      } else out.push(w);
    }
    return out.join(' ');
  }
  function similar(a, b) { // razao de semelhanca simples (bigramas)
    if (a === b) return 1;
    const bg = s => { const r = []; for (let i = 0; i < s.length - 1; i++) r.push(s.slice(i, i + 2)); return r; };
    const A = bg(a), B = bg(b); if (!A.length || !B.length) return 0;
    let hit = 0; const pool = B.slice();
    A.forEach(x => { const k = pool.indexOf(x); if (k >= 0) { hit++; pool.splice(k, 1); } });
    return (2 * hit) / (A.length + B.length);
  }
  function findApp(phrase, apps) { // apps = {id: titulo}
    const p = ' ' + phrase + ' ';
    for (const [names, id] of APP_ALIASES) {
      if (id in apps || id === 'com.palm.app.settings') {
        for (const n of names) if (p.includes(' ' + n + ' ')) return [id, apps[id] || n];
      }
    }
    const ph = phrase.trim(); let best = null, score = 0;
    for (const id in apps) {
      const nt = norm(apps[id]); const s = similar(ph, nt);
      if (s > score) { score = s; best = id; }
      if (nt && ph.length > 2 && (nt.includes(ph) || ph.includes(nt))) return [id, apps[id]];
    }
    if (best && score >= 0.6) return [best, apps[best]];
    return [null, null];
  }

  function parse(text, apps) {
    const raw = norm(text);
    let t = wordsToNumbers(raw).replace(/^(alexa|ok tv|tv)\s+/, '').replace(/\b(por favor|pra mim|para mim)\b/g, '').trim();
    if (!t) return [[], 'Não entendi'];
    let m;

    m = String(text).trim().match(/(?:^|\s)(digit\S*|escrev\S*|pesquis\S*|procur\S*|busc\S*)\s+(.+)/i);
    if (m && /^(alexa |tv )?(digit|escrev|pesquis|procur|busc)/.test(raw)) {
      const payload = m[2].trim(); const acts = [{ t: 'text', s: payload }];
      if (/^(pesquis|procur|busc)/.test(norm(m[1]))) acts.push({ t: 'enter' });
      return [acts, 'Digitando: ' + payload];
    }
    if (/\b(desliga|desligar|apaga|apagar)\b.*\btela\b/.test(t)) return [[{ t: 'screen', on: false }], 'Desligando só a tela'];
    if (/\b(liga|ligar|acende|acender)\b.*\btela\b/.test(t)) return [[{ t: 'screen', on: true }], 'Ligando a tela'];
    if (/\b(desliga|desligar|desligue)\b/.test(t)) return [[{ t: 'poweroff' }], 'Desligando a TV'];
    if (/^(liga|ligar|ligue)( a)?( tv| televisao)?$/.test(t)) return [[{ t: 'poweron' }], 'Ligando a TV'];
    if (/\b(desmuta|desmutar|tira o mudo|tirar o mudo|tira do mudo|volta o som|ativa o som|liga o som)\b/.test(t)) return [[{ t: 'mute', v: false }], 'Som ligado'];
    if (/\b(muta|mutar|mudo|silencio|silencia|silenciar|tira o som)\b/.test(t)) return [[{ t: 'mute', v: true }], 'Mudo'];

    if (t.includes('volume') || /\bmais (alto|baixo)\b/.test(t)) {
      const n = t.match(/(\d+)/);
      const up = /\b(aumenta|aumentar|aumente|sobe|subir|suba|mais alto|mais)\b/.test(t);
      const down = /\b(abaixa|abaixar|abaixe|diminui|diminuir|diminua|desce|descer|baixa|mais baixo|menos)\b/.test(t);
      if (n && !up && !down) { const v = Math.max(0, Math.min(100, +n[1])); return [[{ t: 'setvol', v }], 'Volume ' + v]; }
      const step = n ? +n[1] : 3;
      if (down) return [[{ t: 'volrel', d: -step }], 'Volume -' + step];
      if (up) return [[{ t: 'volrel', d: step }], 'Volume +' + step];
    }

    m = t.match(/\bcanal (\d+)(?: (?:ponto|traco|tracinho) (\d+))?/);
    if (m && !/\b(proximo|anterior)\b/.test(t)) {
      const acts = [{ t: 'app', id: 'com.webos.app.livetv', ifNotLive: true }];
      m[1].split('').forEach(d => acts.push({ t: 'btn', n: d }));
      let label = m[1];
      if (m[2]) { acts.push({ t: 'btn', n: 'DASH' }); m[2].split('').forEach(d => acts.push({ t: 'btn', n: d })); label += '.' + m[2]; }
      acts.push({ t: 'btn', n: 'ENTER' });
      return [acts, 'Canal ' + label];
    }
    if (/\b(proximo canal|canal acima|sobe (o )?canal|canal seguinte|passa (o )?canal)\b/.test(t)) return [[{ t: 'ch', v: 'up' }], 'Próximo canal'];
    if (/\b(canal anterior|canal abaixo|desce (o )?canal|volta (o )?canal)\b/.test(t)) return [[{ t: 'ch', v: 'down' }], 'Canal anterior'];

    m = t.match(/\bhdmi ?(\d)\b/);
    if (m) return [[{ t: 'input', id: 'HDMI_' + m[1] }], 'Entrada HDMI ' + m[1]];

    if (/\b(som|audio|saida)\b/.test(t)) {
      for (const [names, code, label] of SOUND) if (names.some(n => t.includes(n))) return [[{ t: 'sound', v: code }], 'Som no ' + label];
    }

    if (/^pausa/.test(t)) return [[{ t: 'btn', n: 'PAUSE' }], 'Pausado'];
    if (/^(play|continua|continuar|continue|despausa|retoma|retomar|reproduz|reproduzir|toca|tocar|da play)\b/.test(t)) return [[{ t: 'btn', n: 'PLAY' }], 'Play'];
    if (/^(avanca|avancar|adianta|adiantar|acelera)\b/.test(t)) return [[{ t: 'btn', n: 'FASTFORWARD' }], 'Avançando'];
    if (/^(retrocede|retroceder|rebobina|rebobinar|volta um pouco|volta o video)\b/.test(t)) return [[{ t: 'btn', n: 'REWIND' }], 'Voltando'];
    if (/^(parar|para|stop|para o video)$/.test(t)) return [[{ t: 'btn', n: 'STOP' }], 'Parado'];

    const special = [
      [/\blegenda/, 'CC', 'Legendas'], [/\b(guia|programacao)\b/, 'PROGRAM', 'Guia'],
      [/\b(info|informacao|informacoes)\b/, 'INFO', 'Info'], [/\b(ajustes rapidos|menu rapido)\b/, 'QMENU', 'Ajustes rápidos'],
      [/\blista de canais\b/, 'LIST', 'Lista de canais'], [/\b(idioma|dublado|faixa de audio)\b/, 'SAP', 'Áudio'],
      [/\b(recentes|apps recentes)\b/, 'RECENT', 'Recentes'],
    ];
    for (const [rx, btn, label] of special) if (rx.test(t)) return [[{ t: 'btn', n: btn }], label];

    m = t.match(/^(abre|abrir|abra|abri|entra|entrar|entre|vai|vai pro|vai para|coloca|coloque|bota|poe|inicia|iniciar|liga|ligar|quero ver|assistir|ver)\s+(?:no |na |o |a |pro |pra |para o |para a )?(.+)/);
    if (m) {
      const [id, title] = findApp(m[2], apps);
      if (id) return id === 'com.palm.app.settings' ? [[{ t: 'settings' }], 'Abrindo configurações'] : [[{ t: 'app', id }], 'Abrindo ' + title];
    }
    if (/\b(configuracoes|ajustes|configuracao)\b/.test(t)) return [[{ t: 'settings' }], 'Abrindo configurações'];

    const toks = t.replace(/vezes/g, '').replace(/\bpara /g, '').replace(/\bpra /g, '').split(' ').filter(Boolean);
    const acts = [], labels = []; let pending = 1;
    toks.forEach((w, i) => {
      if (/^\d+$/.test(w)) {
        const n = Math.min(+w, 20);
        if (acts.length && i > 0 && NAV[toks[i - 1]]) {
          const last = acts[acts.length - 1]; for (let k = 1; k < n; k++) acts.push(last);
          labels[labels.length - 1] += ' x' + n;
        } else pending = n;
        return;
      }
      const btn = NAV[w];
      if (btn) {
        for (let k = 0; k < pending; k++) acts.push({ t: 'btn', n: btn });
        labels.push(NAV_LABEL[btn] + (pending > 1 ? ' x' + pending : '')); pending = 1;
      }
    });
    if (acts.length) { const s = labels.join(', '); return [acts, s.charAt(0).toUpperCase() + s.slice(1)]; }

    const [id, title] = findApp(t, apps);
    if (id && id !== 'com.palm.app.settings') return [[{ t: 'app', id }], 'Abrindo ' + title];
    return [[], 'Não entendi: "' + String(text).trim() + '"'];
  }

  window.VoiceCmd = { parse, norm };
})();
