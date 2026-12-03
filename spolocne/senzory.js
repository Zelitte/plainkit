/* plainkit. — spoločná knižnica pre nástroje telefónu (/vodovaha, /hlukomer, /ladicka …)
 *
 * Čo tu je:  jazyk (SK/EN, kľúč pk_lang ako na domovskej stránke) · povolenie pohybových senzorov
 *            (iPhone ho dá len po ťuknutí) · smer gravitácie s vyhladením · mikrofón · zapnutá obrazovka
 * Čo tu NIE je: žiadna požiadavka na sieť. Dáta zo senzorov a mikrofónu sa spracúvajú len v tomto
 *               prehliadači a nikam sa neposielajú. Nič sa nenahráva.
 */
(function (root) {
  'use strict';
  var PK = {};
  var D2R = Math.PI / 180, R2D = 180 / Math.PI;

  /* ───────── úložisko (môže zlyhať v súkromnom režime) ───────── */
  PK.store = {
    get: function (k, def) { try { var v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch (e) { return def; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  /* ───────── jazyk ─────────
   * T = { sk:{...}, en:{...} }. Prvky s data-i="kľúč" dostanú textContent, data-i-title → title.
   * Kľúč 'title' nastaví document.title. Jazyk zdieľa kľúč pk_lang s domovskou stránkou.
   * onApply sa volá pri prepnutí jazyka (nie pri prvom načítaní — stránka si ho zavolá sama). */
  PK.i18n = function (T, onApply) {
    var lang = 'sk';
    try { var s = localStorage.getItem('pk_lang'); if (s === 'en' || s === 'sk') lang = s; } catch (e) {}
    function t(k) { return (T[lang] && T[lang][k] != null) ? T[lang][k] : (T.sk[k] != null ? T.sk[k] : k); }
    function apply(first) {
      document.documentElement.lang = lang;
      if (T[lang].title) document.title = T[lang].title;
      document.querySelectorAll('[data-i]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i')); });
      document.querySelectorAll('[data-i-title]').forEach(function (el) { el.title = t(el.getAttribute('data-i-title')); });
      document.querySelectorAll('.lang button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-lang') === lang); });
      if (onApply && first !== true) onApply(lang);
    }
    document.querySelectorAll('.lang button').forEach(function (b) {
      b.addEventListener('click', function () {
        lang = b.getAttribute('data-lang');
        try { localStorage.setItem('pk_lang', lang); } catch (e) {}
        apply();
      });
    });
    apply(true);
    return { t: t, lang: function () { return lang; } };
  };

  /* ───────── matematika (testovaná v Node) ───────── */
  PK.math = {
    // Vektor „hore" v súradniciach telefónu z deviceorientation (β, γ v stupňoch).
    // x = doprava, y = k hornému okraju, z = von z displeja. Plochý telefón displejom hore → (0,0,1).
    upFromEuler: function (beta, gamma) {
      var b = beta * D2R, g = gamma * D2R;
      return [-Math.sin(g) * Math.cos(b), Math.sin(b), Math.cos(g) * Math.cos(b)];
    },
    norm: function (v) { var n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; },
    dot: function (a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; },
    // Otočenie x,y z rámca telefónu do rámca obrazovky (keď sa stránka otočí na šírku).
    // angle = screen.orientation.angle (0/90/180/270).
    toScreen: function (x, y, angle) {
      var a = angle * D2R, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
      return [x * c - y * s, x * s + y * c];
    },
    // Plocha: sklon okolo osí v stupňoch (x = doprava hore, y = horný okraj hore).
    flatTilt: function (u) { return [Math.atan2(u[0], u[2]) * R2D, Math.atan2(u[1], u[2]) * R2D]; },
    // Hrana: uhol medzi „hore" obrazovky a skutočným hore (−180…180). 0 = spodná hrana vodorovne.
    edgeAngle: function (sx, sy) { return Math.atan2(sx, sy) * R2D; },
    // Odchýlka od najbližšieho násobku 90° (vodorovne / zvislo).
    snap90: function (deg) { var k = Math.round(deg / 90); return { dev: deg - k * 90, k: ((k % 4) + 4) % 4 }; },
    // Kalibrácia otočením o 180°: r1 = s + b, r2 = −s + b → b = (r1 + r2) / 2
    bias: function (r1, r2) { return (r1 + r2) / 2; }
  };

  PK.screenAngle = function () {
    var a = (root.screen && screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle
      : (typeof root.orientation === 'number' ? root.orientation : 0);
    return ((a % 360) + 360) % 360;
  };

  /* ───────── pohybové senzory ───────── */
  PK.motion = {
    // Treba volať z kliknutia (iPhone). Vráti 'granted' | 'denied' | 'unsupported'.
    request: function () {
      var hasO = 'DeviceOrientationEvent' in root, hasM = 'DeviceMotionEvent' in root;
      if (!hasO && !hasM) return Promise.resolve('unsupported');
      var asks = [];
      if (hasO && typeof DeviceOrientationEvent.requestPermission === 'function') asks.push(DeviceOrientationEvent.requestPermission());
      if (hasM && typeof DeviceMotionEvent.requestPermission === 'function') asks.push(DeviceMotionEvent.requestPermission());
      if (!asks.length) return Promise.resolve('granted');
      return Promise.all(asks).then(function (r) { return r.every(function (x) { return x === 'granted'; }) ? 'granted' : 'denied'; },
        function () { return 'denied'; });
    },
    /* Spustí meranie smeru gravitácie. cb({u:[x,y,z], still:bool}) — u je vyhladený jednotkový vektor „hore".
     * Prednostne akcelerometer (presnejší pri telefóne na výšku); jeho znamienko sa overí voči
     * deviceorientation, lebo prehliadače sa v ňom historicky líšili. onNone() = senzor sa neozval. */
    start: function (cb, onNone, opts) {
      opts = opts || {};
      var tau = opts.tau || 0.25;                 // časová konštanta vyhladenia [s]
      var f = null, jitter = 0, lastT = 0, got = false;
      var uO = null, sign = 0, votes = 0, nVotes = 0;

      function feed(raw, t) {
        got = true;
        var dt = lastT ? Math.min(0.2, (t - lastT) / 1000) : 0.016; lastT = t;
        var a = 1 - Math.exp(-dt / tau);
        if (!f) f = raw.slice();
        var prev = f;
        f = PK.math.norm([f[0] + a * (raw[0] - f[0]), f[1] + a * (raw[1] - f[1]), f[2] + a * (raw[2] - f[2])]);
        var d = Math.acos(Math.max(-1, Math.min(1, PK.math.dot(raw, prev))));
        jitter += (1 - Math.exp(-dt / 0.4)) * (d - jitter);
        cb({ u: f, still: jitter < 0.012 });
      }
      function onO(e) {
        if (e.beta == null || e.gamma == null) return;
        uO = PK.math.upFromEuler(e.beta, e.gamma);
        if (!hasMotionData) feed(uO, e.timeStamp || performance.now());
      }
      var hasMotionData = false;
      function onM(e) {
        var g = e.accelerationIncludingGravity;
        if (!g || g.x == null || g.z == null) return;
        var n = Math.hypot(g.x, g.y, g.z); if (n < 3) return;
        var v = [g.x / n, g.y / n, g.z / n];
        if (!sign) {                                // overenie znamienka voči orientácii
          if (!uO) return;                          // bez orientácie zatiaľ čakáme (onO kreslí)
          var dd = PK.math.dot(v, uO);
          if (Math.abs(dd) > 0.6) { votes += dd > 0 ? 1 : -1; nVotes++; }
          if (nVotes >= 8) sign = votes >= 0 ? 1 : -1; else return;
        }
        hasMotionData = true;
        feed([v[0] * sign, v[1] * sign, v[2] * sign], e.timeStamp || performance.now());
      }
      root.addEventListener('deviceorientation', onO);
      root.addEventListener('devicemotion', onM);
      // Bez deviceorientation (zriedkavé) prijmi akcelerometer podľa špecifikácie.
      var fallback = setTimeout(function () { if (!uO && !sign) sign = 1; }, 1200);
      var none = setTimeout(function () { if (!got && onNone) onNone(); }, 2500);
      return function stop() {
        clearTimeout(fallback); clearTimeout(none);
        root.removeEventListener('deviceorientation', onO);
        root.removeEventListener('devicemotion', onM);
      };
    }
  };

  /* ───────── mikrofón ─────────
   * Vypína automatické zosilnenie a potláčanie šumu (inak by merač klamal).
   * Zvuk sa len analyzuje v pamäti, nenahráva sa a neodosiela. */
  PK.mic = {
    open: function (fftSize) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('unsupported'));
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      }).then(function (stream) {
        var AC = root.AudioContext || root.webkitAudioContext;
        var ctx = new AC();
        var src = ctx.createMediaStreamSource(stream);
        var an = ctx.createAnalyser();
        an.fftSize = fftSize || 2048;
        an.smoothingTimeConstant = 0;
        src.connect(an);                            // NEpripája sa do reproduktora
        if (ctx.state === 'suspended') ctx.resume();
        return {
          ctx: ctx, analyser: an, stream: stream, sampleRate: ctx.sampleRate,
          close: function () { stream.getTracks().forEach(function (t) { t.stop(); }); try { ctx.close(); } catch (e) {} }
        };
      });
    }
  };

  /* ───────── obrazovka nezhasne počas merania ───────── */
  PK.wake = (function () {
    var lock = null, want = false;
    function get() {
      if (!want || !navigator.wakeLock || document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(function (l) { lock = l; }, function () {});
    }
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') get(); });
    return {
      on: function () { want = true; get(); },
      off: function () { want = false; if (lock) { lock.release().catch(function () {}); lock = null; } }
    };
  })();

  /* ───────── kompas ─────────
   * cb({heading, accuracy|null, flat}) — smer v stupňoch od magnetického severu (0…360).
   * Ležiaci telefón: smer horného okraja obrazovky. Zdvihnutý telefón: smer, kam mieri zadný fotoaparát.
   * Android: deviceorientationabsolute (alpha voči severu). iPhone: webkitCompassHeading. */
  PK.math.compassFromEuler = function (alpha, beta, gamma, screenAngle) {
    var a = alpha * D2R, b = beta * D2R, g = gamma * D2R;
    var ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
    // R = Rz(a)·Rx(b)·Ry(g): stĺpce = osi telefónu v zemskom rámci (x = východ, y = sever, z = hore)
    var R = [
      [ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg],
      [sa * cg + ca * sb * sg,  ca * cb, sa * sg - ca * sb * cg],
      [-cb * sg,                sb,      cb * cg]
    ];
    var s = (screenAngle || 0) * D2R, fx = Math.round(Math.sin(s)), fy = Math.round(Math.cos(s));
    // dopredu pri ležaní = horný okraj obrazovky; pri zdvihnutí = zadná strana (−z)
    var top = [R[0][0] * fx + R[0][1] * fy, R[1][0] * fx + R[1][1] * fy, R[2][0] * fx + R[2][1] * fy];
    var back = [-R[0][2], -R[1][2], -R[2][2]];
    var flat = Math.abs(R[2][2]) > 0.6;          // os z telefónu je skoro zvislá → leží
    var v = flat ? top : back;
    var h = Math.atan2(v[0], v[1]) * R2D;
    return { heading: (h + 360) % 360, flat: flat };
  };
  PK.compass = {
    start: function (cb, onNone) {
      var got = false, absSeen = false, sx = 0, sy = 0, init = false;
      function out(h, acc, flat) {
        var r = h * D2R;                          // kruhové vyhladenie (359° a 1° sú blízko)
        if (!init) { sx = Math.sin(r); sy = Math.cos(r); init = true; }
        sx += 0.2 * (Math.sin(r) - sx); sy += 0.2 * (Math.cos(r) - sy);
        got = true;
        cb({ heading: (Math.atan2(sx, sy) * R2D + 360) % 360, accuracy: acc, flat: flat });
      }
      function onAbs(e) {
        if (e.alpha == null) return;
        absSeen = true;
        var c = PK.math.compassFromEuler(e.alpha, e.beta, e.gamma, PK.screenAngle());
        out(c.heading, null, c.flat);
      }
      function onRel(e) {
        if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {   // iPhone
          var h = (e.webkitCompassHeading + PK.screenAngle()) % 360;
          var flat = e.beta != null && Math.abs(e.beta) < 50 && Math.abs(e.gamma) < 50;
          out(h, typeof e.webkitCompassAccuracy === 'number' ? e.webkitCompassAccuracy : null, flat);
        } else if (!absSeen && e.absolute === true && e.alpha != null) {                  // napr. Firefox
          var c = PK.math.compassFromEuler(e.alpha, e.beta, e.gamma, PK.screenAngle());
          out(c.heading, null, c.flat);
        }
      }
      root.addEventListener('deviceorientationabsolute', onAbs);
      root.addEventListener('deviceorientation', onRel);
      var none = setTimeout(function () { if (!got && onNone) onNone(); }, 3000);
      return function stop() {
        clearTimeout(none);
        root.removeEventListener('deviceorientationabsolute', onAbs);
        root.removeEventListener('deviceorientation', onRel);
      };
    }
  };

  /* ───────── kamera (lupa, skener) ─────────
   * Obraz ostáva v prehliadači, nič sa neukladá ani neodosiela.
   * zoom/torch sú len tam, kde ich telefón cez prehliadač ponúka (typicky Android Chrome). */
  PK.cam = {
    open: function (video, opts) {
      opts = opts || {};
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('unsupported'));
      return navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: opts.facing || 'environment' }, width: { ideal: opts.width || 1920 }, height: { ideal: opts.height || 1080 } }
      }).then(function (stream) {
        var track = stream.getVideoTracks()[0];
        video.setAttribute('playsinline', ''); video.muted = true;   // iPhone inak otvorí celú obrazovku
        video.srcObject = stream;
        var p = video.play(); if (p && p.catch) p.catch(function () {});
        var caps = {};
        try { caps = track.getCapabilities ? track.getCapabilities() : {}; } catch (e) {}
        var torchOn = false;
        var cam = {
          stream: stream, track: track,
          zoom: caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1 } : null,
          torch: !!caps.torch,
          setZoom: function (z) { return track.applyConstraints({ advanced: [{ zoom: z }] }).catch(function () {}); },
          setTorch: function (on) { torchOn = on; return track.applyConstraints({ advanced: [{ torch: on }] }).catch(function () {}); },
          torchOn: function () { return torchOn; },
          // Zastaví stopy, vypne baterku a odpojí stream od videa (inak by prvok držal odkaz na mŕtvy stream).
          stop: function () {
            if (torchOn) { torchOn = false; try { track.applyConstraints({ advanced: [{ torch: false }] }).catch(function () {}); } catch (e) {} }
            stream.getTracks().forEach(function (t) { t.stop(); });
            try { video.pause(); } catch (e) {}
            video.srcObject = null;
          }
        };
        return new Promise(function (ok) {                        // počkaj na rozmery obrazu
          if (video.videoWidth) return ok(cam);
          video.addEventListener('loadedmetadata', function () { ok(cam); }, { once: true });
          setTimeout(function () { ok(cam); }, 2500);
        });
      });
    }
  };

  PK.isTouch = function () { return !!(root.matchMedia && matchMedia('(pointer:coarse)').matches); };

  root.PK = PK;
  if (typeof module !== 'undefined' && module.exports) module.exports = PK;
})(typeof window !== 'undefined' ? window : globalThis);
