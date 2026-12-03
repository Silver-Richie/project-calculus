/**
 * Calculus Bridge — App Engine v4
 * Konten (materi, soal, pembahasan, grafik) dimuat dari database lewat
 * /api/curriculum/; tidak ada lagi materi yang ditulis langsung di JS.
 *
 * Modules:
 *   SFX             – Web Audio synthesizer
 *   State           – LocalStorage game state (progres per fakultas)
 *   Nav             – Bottom nav + sidebar routing
 *   Mascot          – Reactive SVG character
 *   Curriculum      – Data kurikulum dari API
 *   SkillTree       – Peta belajar (Level Up)
 *   Catalogue       – Halaman Lesson, dikelompokkan per berkas sumber
 *   QuizEngine      – Kuis hint bertahap + pembahasan dengan grafik slider (GraphLab)
 *   Drawer          – Panel materi/kuis/bank soal (node bertopik diteruskan ke Practice, static/js/practice.js)
 *   DiagnosticModal – Tes diagnostik adaptif (dinilai di server)
 *   Confetti        – Canvas particle burst
 */

/** Token CSRF Django dari cookie (untuk fetch POST). */
function csrfToken() {
  return document.cookie.split('; ').find((c) => c.startsWith('csrftoken='))?.split('=')[1] || '';
}

/** POST JSON ke API Django; mengembalikan objek JSON (atau melempar Error). */
async function postJSON(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken() },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `HTTP ${res.status}`), { data, status: res.status });
  return data;
}

/* ════════════════════════════════════════════════════════════════
   SFX — Minimal Web Audio synthesizer (no external files needed)
   ════════════════════════════════════════════════════════════════ */
const SFX = (() => {
  let ctx = null;
  let on = true;

  function init() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  }

  function tone(freq, type = 'sine', dur = 0.12, delay = 0, vol = 0.1) {
    if (!on) return;
    init();
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + delay);
      gain.gain.setValueAtTime(vol, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + delay + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + dur);
    } catch (_) { }
  }

  return {
    toggle() {
      on = !on;
      const btn = document.getElementById('sound-toggle-btn');
      if (btn) { btn.innerHTML = on ? `${Icon('sound')}<span class="snd-label"> Suara</span>` : `${Icon('sound-off')}<span class="snd-label"> Mute</span>`; btn.classList.toggle('muted', !on); }
      if (on) this.click();
      return on;
    },
    click() { tone(600, 'triangle', 0.04); },
    correct() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 'triangle', 0.18, i * 0.08, 0.14)); },
    wrong() { tone(220, 'sine', 0.18); tone(185, 'sine', 0.25, 0.14); },
    fanfare() {
      [[523, .12, 0], [659, .12, .1], [784, .14, .2], [1046, .35, .32]].forEach(([f, d, t]) => tone(f, 'sine', d, t, .18));
    },
    hint() { tone(440, 'sine', 0.1); },
  };
})();

/* ════════════════════════════════════════════════════════════════
   STATE — LocalStorage persistence
   Progres disimpan per fakultas karena tiap fakultas punya skill tree sendiri
   (Tahap 1–5 umum + Tahap 6–8 khusus fakultas).
   ════════════════════════════════════════════════════════════════ */
const State = (() => {
  // Profil akun yang login (dikirim server lewat json_script di index.html)
  const SERVER = (() => {
    try { return JSON.parse(document.getElementById('server-profile')?.textContent || 'null'); }
    catch (_) { return null; }
  })();
  // State disimpan per akun agar beberapa akun di satu browser tidak tercampur.
  const KEY = SERVER ? `cb_state_v4:${SERVER.username}` : 'cb_state_v4';
  const DEFAULTS = {
    faculty: 'fasilkom',
    xp: 0, streak: 1, hearts: 10, maxHearts: 10, heartsRefillAt: null, gems: 100,
    progress: {},   // { ft: { completed: [slug...], active: slug|null } }
    sound: true,
  };
  const FAC_LABELS = { fasilkom: `${Icon('fac-fasilkom')} Fasilkom`, fmipa: `${Icon('fac-fmipa')} FMIPA`, ft: `${Icon('fac-ft')} Fak. Teknik` };

  let s = (() => {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(KEY))); }
    catch (_) { return { ...DEFAULTS }; }
  })();

  /**
   * Menggabungkan data server ke state lokal: fakultas akun, XP, dan progres
   * hasil tes diagnostik (node yang dilewati = selesai, node rekomendasi = aktif).
   */
  /** Nyawa selalu mengikuti server (sumber kebenaran); refillAt = cap waktu lokal saat nyawa penuh lagi. */
  function applyHearts(h) {
    if (!h) return;
    s.hearts = h.hearts;
    s.maxHearts = h.max_hearts;
    s.heartsRefillAt = h.refill_at ? Date.now() + h.refill_in * 1000 : null;
  }

  if (SERVER) {
    applyHearts(SERVER.hearts);
    if (SERVER.faculty) s.faculty = SERVER.faculty;
    // XP & level hanya dari server (XP didapat dari sesi topik); nilai lama di localStorage diabaikan.
    s.xp = SERVER.xp || 0;
    s.level = SERVER.level || null;
    // Diamond juga hanya dari server (didapat & dibelanjakan di sana, lihat shop.py).
    s.gems = SERVER.gems || 0;
    // Streak harian dari server (streak.py); 0 bila sudah putus.
    if (SERVER.streak) s.streak = SERVER.streak.days;
    const p = s.progress[s.faculty] || (s.progress[s.faculty] = { completed: [], active: null });
    (SERVER.completed || []).forEach((slug) => { if (!p.completed.includes(slug)) p.completed.push(slug); });
    // Server adalah sumber kebenaran sub-level aktif: nilai lokal bisa usang (mis. node kurikulum lama).
    if (SERVER.active && !p.completed.includes(SERVER.active)) p.active = SERVER.active;
  }

  /** Simpan pilihan fakultas ke akun (UserProfile) di server. */
  function syncFaculty(f) {
    if (!SERVER) return;
    postJSON('/api/profile/faculty/', { faculty: f }).catch(() => {});
  }

  function prog() {
    if (!s.progress[s.faculty]) s.progress[s.faculty] = { completed: [], active: null };
    return s.progress[s.faculty];
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (_) { }
    updateHUD();
  }

  function setText(id, val) {
    const el = document.getElementById(id);
    if (!el) return;
    const changed = el.textContent !== String(val) && el.dataset.shown;
    el.textContent = val;
    el.dataset.shown = '1';
    if (changed && id.startsWith('hud-')) {
      el.classList.remove('hud-bump');
      void el.offsetWidth;   // mulai ulang animasi
      el.classList.add('hud-bump');
    }
  }

  function updateHUD() {
    setText('hud-xp-val', `${s.xp} XP`);
    if (s.level) {
      setText('hud-level-val', `Lv ${s.level.level}`);
      const lv = document.getElementById('hud-level');
      if (lv) lv.title = `Level ${s.level.level} · ${s.level.into}/${s.level.need} XP menuju Level ${s.level.level + 1}`;
      setText('profile-level', s.level.level);
      setText('profile-level-text', `${s.level.into} / ${s.level.need} XP menuju Level ${s.level.level + 1}`);
      const bar = document.getElementById('profile-level-bar');
      if (bar) bar.style.width = `${s.level.percent}%`;
    }
    setText('hud-streak-val', s.streak);
    setText('hud-hearts-val', `${s.hearts}/${s.maxHearts}`);
    const pill = document.getElementById('hud-hearts-pill');
    if (pill) {
      pill.title = s.heartsRefillAt ? `Heart penuh lagi dalam ${refillText()}` : 'Heart penuh';
      pill.classList.toggle('hearts-empty', s.hearts <= 0);
    }
    setText('hud-gems-val', s.gems);
    setText('profile-xp', s.xp);
    setText('profile-streak', s.streak);
    setText('profile-hearts', s.hearts);
    setText('profile-gems', s.gems);
    const facBadge = document.getElementById('hud-faculty-badge');
    if (facBadge) facBadge.innerHTML = FAC_LABELS[s.faculty] || FAC_LABELS.fasilkom;

    ['fasilkom', 'fmipa', 'ft'].forEach((f) => {
      const el = document.getElementById(`sidebar-${f}`);
      if (el) el.classList.toggle('active', f === s.faculty);
    });
    document.querySelectorAll('.fac-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.fac === s.faculty);
    });
    if (typeof SkillTree !== 'undefined') SkillTree.refreshStates();
  }

  /** Sisa waktu sampai nyawa penuh, mis. "5 jam 20 menit". */
  function refillText() {
    const sec = Math.max(0, Math.round(((s.heartsRefillAt || 0) - Date.now()) / 1000));
    const h = Math.floor(sec / 3600), m = Math.ceil((sec % 3600) / 60);
    return h ? `${h} jam ${m} menit` : `${Math.max(1, m)} menit`;
  }

  // Isi ulang tampilan saat waktunya tiba (server tetap memeriksa ulang saat sesi dibuka).
  setInterval(() => {
    if (s.heartsRefillAt && Date.now() >= s.heartsRefillAt) {
      s.hearts = s.maxHearts; s.heartsRefillAt = null; save();
    } else if (s.heartsRefillAt) updateHUD();
  }, 30000);

  function floatXP(amount, unit = 'XP', target = 'hud-xp') {
    const el = document.getElementById(target);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const tag = document.createElement('span');
    tag.className = 'float-xp';
    tag.innerHTML = `+${amount} ${unit}!`;   // unit boleh berupa ikon SVG (Icon)
    tag.style.cssText = `left:${r.left + 8}px;top:${r.top - 10}px;`;
    document.body.appendChild(tag);
    setTimeout(() => tag.remove(), 1200);
  }

  return {
    get: () => s,
    progress: prog,
    /** Terapkan XP & level hasil sesi dari server; animasi "+n XP" bila bertambah. */
    setLevel(level, gained) {
      if (!level) return;
      s.xp = level.xp; s.level = level; save();
      if (gained) floatXP(gained);
    },
    /** Terapkan status nyawa dari server; animasi goyang bila nyawa berkurang. */
    setHearts(h) {
      const before = s.hearts;
      applyHearts(h); save();
      const p = document.getElementById('hud-hearts-pill');
      if (p && s.hearts < before) { p.classList.add('hearts-shake'); setTimeout(() => p.classList.remove('hearts-shake'), 500); }
    },
    hasHearts: () => s.hearts > 0,
    /** Saldo diamond dari server; animasi "+n 💎" bila bertambah. */
    /** Status streak terbaru dari server (setelah sesi latihan / duel): HUD + banner beranda. */
    setStreak(st) {
      if (!st) return;
      s.streak = st.days; save();
      if (typeof Reminder !== 'undefined') Reminder.setStreak(st);
    },
    setGems(n) {
      const gained = n - s.gems;
      s.gems = n; save();
      if (gained > 0) floatXP(gained, Icon('diamond'), 'hud-gems');
    },
    refillText,
    setFaculty(f) {
      if (s.faculty === f) return;
      s.faculty = f; save(); SFX.click();
      syncFaculty(f);
      Curriculum.load(f);
    },
    /** Status node: 'completed' | 'active' | 'locked'. Node pertama otomatis aktif. */
    nodeStatus(slug, tree) {
      const p = prog();
      if (p.completed.includes(slug)) return 'completed';
      // Abaikan sub-level aktif yang tidak ada lagi di peta (sisa kurikulum lama) atau sudah selesai,
      // agar sub-level pertama yang belum selesai tetap terbuka.
      const valid = p.active && !p.completed.includes(p.active) && tree.some((n) => n.slug === p.active);
      const active = valid ? p.active : tree.find((n) => !p.completed.includes(n.slug))?.slug;
      return slug === active ? 'active' : 'locked';
    },
    completeNode(slug, nextSlug) {
      const p = prog();
      if (!p.completed.includes(slug)) p.completed.push(slug);
      if (SERVER) postJSON('/api/progress/node/', { slug }).catch(() => {});
      if (nextSlug && !p.completed.includes(nextSlug)) p.active = nextSlug;
      else if (!nextSlug) p.active = null;
      save();
    },
    /** Dipakai diagnostik: semua node sebelum `slug` dianggap lulus, `slug` menjadi aktif. */
    startFrom(slug, tree) {
      const p = prog();
      const idx = tree.findIndex((n) => n.slug === slug);
      tree.slice(0, Math.max(0, idx)).forEach((n) => { if (!p.completed.includes(n.slug)) p.completed.push(n.slug); });
      p.active = slug;
      save();
    },
    save, updateHUD,
  };
})();

/* ════════════════════════════════════════════════════════════════
   NAV — Bottom navigation + page routing
   ════════════════════════════════════════════════════════════════ */
const Nav = (() => {
  const pages = ['levelup', 'lesson', 'free', 'ranked', 'rank', 'user', 'shop'];

  return {
    go(page) {
      SFX.click();
      pages.forEach(p => {
        const sec = document.getElementById(`page-${p}`);
        const btn = document.getElementById(`bnav-${p}`);
        if (sec) sec.classList.toggle('active', p === page);
        if (btn) btn.classList.toggle('active', p === page);
      });
      document.querySelectorAll('.sidebar-item[data-page]').forEach((el) => el.classList.toggle('active', el.dataset.page === page));
      if (page === 'free' && typeof FreePractice !== 'undefined') FreePractice.render();
      if (page === 'rank' && typeof Leaderboard !== 'undefined') Leaderboard.load();
      if (page === 'ranked' && typeof Ranked !== 'undefined') Ranked.render();
      if (page === 'shop' && typeof Shop !== 'undefined') Shop.load();
      if (typeof Tour !== 'undefined') Tour.onPage(page);      // tur panduan halaman ini (sekali saja)
    },
  };
})();

/* ════════════════════════════════════════════════════════════════
   MASCOT — Archie the Axolotl reactive states
   ════════════════════════════════════════════════════════════════ */
const Mascot = (() => {
  const moods = ['idle', 'celebrate', 'thinking', 'comfort'];
  const quotes = [
    "Halo, aku Archie, partner kamu buat naklukin kalkulus.",
    "Fun fact: notasi dy/dx itu dari Leibniz, kalau Newton pakai titik ẏ.",
    "Limit itu kayak ngedeketin gebetan: sedekat mungkin, tapi gak pernah nyentuh.",
    "Turunan itu speedometer: laju perubahan di satu momen.",
    "Integral itu ngitung luas di bawah kurva dengan ngejumlahin potongan-potongan kecil.",
    "Salah itu normal. Otakmu lagi bikin koneksi baru.",
    "Satu kuis sehari, lama-lama kalkulus jadi temen.",
  ];

  function setMood(mood, text) {
    const svg = document.getElementById('mascot-svg');
    if (svg) {
      moods.forEach(m => svg.classList.remove(`mascot-${m}`));
      svg.classList.add(`mascot-${mood}`);
    }
    if (text) say(text);
  }

  function say(text) {
    const el = document.getElementById('mascot-speech');
    if (!el) return;
    el.innerHTML = text;
    el.classList.remove('bubble-pop');
    void el.offsetWidth;
    el.classList.add('bubble-pop');
  }

  return {
    setMood,
    say,
    randomQuote() {
      const q = quotes[Math.floor(Math.random() * quotes.length)];
      setMood('wave', q);
      SFX.click();
    },
  };
})();

/* ════════════════════════════════════════════════════════════════
   CURRICULUM — data materi & soal dari database (/api/curriculum/)
   ════════════════════════════════════════════════════════════════ */
const Curriculum = (() => {
  let data = { tree: [], documents: [], references: [], faculties: [], main_levels: [], session_progress: {} };
  const FAC_DESC = {
    fasilkom: 'Jalur <strong>Fasilkom</strong> — Kalkulus untuk Komputasi dan AI',
    fmipa: 'Jalur <strong>FMIPA</strong> — Analisis dan Ketelitian Konsep',
    ft: 'Jalur <strong>Fak. Teknik</strong> — Kalkulus untuk Pemodelan Rekayasa',
  };

  async function load(faculty) {
    const treeEl = document.getElementById('skill-tree');
    if (treeEl) treeEl.innerHTML = '<p class="loading-text">Lagi nyiapin skill tree…</p>';
    try {
      const res = await fetch(`/api/curriculum/?faculty=${encodeURIComponent(faculty)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      console.error('[Curriculum] gagal memuat', err);
      if (treeEl) treeEl.innerHTML = '<p class="loading-text">Materi gagal dimuat. Coba refresh halaman, ya. (Dev: pastikan server jalan &amp; data sudah di-seed.)</p>';
      return;
    }
    const desc = document.getElementById('tree-fac-desc');
    if (desc) desc.innerHTML = FAC_DESC[faculty] || '';
    SkillTree.render();
    Catalogue.render();
    if (typeof Lessons !== 'undefined') Lessons.render();
  }

  return {
    load,
    get tree() { return data.tree || []; },
    get mainLevels() { return data.main_levels || []; },
    get requiredSessions() { return data.required_sessions || 3; },
    /** Progres sesi user: { [sessionId]: { attempts, best, last, passed } } */
    sessionProgress(id) { return (data.session_progress || {})[id] || null; },
    setSessionProgress(id, p) { (data.session_progress || (data.session_progress = {}))[id] = p; },
    /** Cari topik beserta node induknya. */
    topic(slug) {
      for (const n of data.tree || []) {
        const t = (n.topics || []).find((x) => x.slug === slug);
        if (t) return { topic: t, node: n };
      }
      return null;
    },
    get documents() { return data.documents || []; },
    node(slug) { return (data.tree || []).find((n) => n.slug === slug) || (data.references || []).find((n) => n.slug === slug); },
    question(code) {
      for (const n of data.tree || []) {
        const q = (n.questions || []).find((x) => x.code === code);
        if (q) return { q, node: n };
      }
      return null;
    },
    nextOf(slug) {
      const t = data.tree || [];
      const i = t.findIndex((n) => n.slug === slug);
      return i >= 0 && i + 1 < t.length ? t[i + 1].slug : null;
    },
  };
})();

const DIFF_LABEL = { basic: 'Dasar / Mudah', medium: 'Sedang', high: 'Sulit' };

/**
 * Papan tulis kuis. Saat soal tampil, isi drawer melebar jadi dua kolom (kelas .quiz-mode):
 * kiri soal & jawaban, kanan papan tulis. Setiap soal memakai papan sendiri
 * (kunci = id/kode soal), jadi soal baru selalu kosong dan coretan lama kembali
 * bila soal yang sama dibuka lagi.
 */
const QuizBoard = {
  show(key) {
    const drawer = document.getElementById('lesson-drawer');
    if (!drawer || typeof Whiteboard === 'undefined') return;
    drawer.classList.add('quiz-mode');
    Whiteboard.mount(document.getElementById('quiz-board'))?.load(`quiz:${key}`);
  },
  hide() {
    document.getElementById('lesson-drawer')?.classList.remove('quiz-mode');
  },

  /**
   * Coretan papan soal yang sedang tampil, untuk Arsip Coret-coretan (history.js).
   * Vektor, bukan gambar: titik dibulatkan 4 desimal agar payload-nya ringan.
   * `space` menandai satuan titik — 'norm' (pecahan lebar papan, papan tulis biasa)
   * atau 'world' (piksel kanvas, papan tulis pan/zoom) — supaya viewer riwayat tetap
   * menggambar benar walau versi papan tulisnya berganti.
   */
  strokes() {
    const board = document.getElementById('quiz-board')?._wb;
    const list = board?.state?.strokes || [];
    if (!list.length) return null;
    return {
      v: 1,
      space: board.view ? 'world' : 'norm',
      strokes: list.map((s) => ({
        tool: s.tool, color: s.color, size: s.size, pressure: !!s.pressure,
        pts: s.pts.map((p) => p.map((n) => Math.round(n * 1e4) / 1e4)),
      })),
    };
  },
};

/* ════════════════════════════════════════════════════════════════
   SKILL TREE — Peta belajar (halaman Level Up)
   ════════════════════════════════════════════════════════════════ */
const SkillTree = (() => {
  function render() {
    const wrap = document.getElementById('skill-tree');
    if (!wrap) return;
    const tree = Curriculum.tree;
    const levels = Object.fromEntries(Curriculum.mainLevels.map((m) => [m.slug, m]));
    let lastGroup = null;
    wrap.innerHTML = tree.map((n, i) => {
      // Level utama hanya tampil sebagai judul pengelompokan.
      const group = n.main_level || (n.faculty ? 'khusus' : 'umum');
      const connector0 = i < tree.length - 1 ? '<div class="tree-connector"></div>' : '';
      // Sub-level bertopik: banner (level + sub-level) lalu satu node per topik (Practice.pathHTML).
      if ((n.topics || []).length) {
        lastGroup = group;
        return Practice.pathHTML(n, levels[group]) + connector0;
      }
      let header = '';
      if (group !== lastGroup) {
        const lvl = levels[group];
        header = lvl
          ? `<div class="tree-level-label"><span>${Icon.level(lvl)}</span> Level Utama ${lvl.order}: ${lvl.title}</div>`
          : `<div class="tree-group-label">${group === 'umum' ? `${Icon('book')} Materi Umum` : `${Icon('cap')} Materi Khusus`}</div>`;
        lastGroup = group;
      }
      const connector = i < tree.length - 1 ? '<div class="tree-connector"></div>' : '';
      const zig = ['zig-left', '', 'zig-right', ''][i % 4];
      return `${header}
        <div class="tree-node${n.is_boss ? ' node-boss' : ''} ${zig}" id="node-${n.slug}" data-slug="${n.slug}"
             onclick="Drawer.open('${n.slug}')">
          <button class="node-btn" title="${n.title}">${Icon.of(n.icon)}</button>
          <span class="node-label">${n.title.replace(/^Tahap \d+:\s*/, '')}${(n.topics || []).length ? `<small>${n.topics.length} topik</small>` : ''}</span>
        </div>${connector}`;
    }).join('');
    refreshStates();
  }

  function refreshStates() {
    const tree = Curriculum.tree;
    document.querySelectorAll('#skill-tree .tree-node').forEach((el) => {
      const st = State.nodeStatus(el.dataset.slug, tree);
      el.classList.remove('node-completed', 'node-active', 'node-locked');
      el.classList.add(`node-${st}`);
      const btn = el.querySelector('.node-btn');
      const n = Curriculum.node(el.dataset.slug);
      if (btn && n) btn.innerHTML = st === 'completed' ? Icon('check') : st === 'locked' ? Icon('lock') : Icon.of(n.icon);
    });
    if (typeof Practice !== 'undefined') Practice.refreshPath();
    if (typeof Catalogue !== 'undefined') Catalogue.refreshStates();
  }

  return { render, refreshStates };
})();

/* ════════════════════════════════════════════════════════════════
   CATALOGUE — Halaman Lesson, dikelompokkan per berkas sumber
   ════════════════════════════════════════════════════════════════ */
const Catalogue = (() => {
  const CAT_ICON = { materi: 'book', soal: 'doc', lampiran: 'book', buku: 'book' };

  function nodeCard(n) {
    return `
      <div class="lesson-card" data-slug="${n.slug}" onclick="Drawer.open('${n.slug}', { browse: true })">
        <div class="lesson-card-icon">${Icon.of(n.icon)}</div>
        <div class="lesson-card-title">${n.title}</div>
        <div class="lesson-card-desc">${n.subtitle || ''}</div>
        <div class="lesson-card-meta">
          ${n.kind === 'reference' ? 'Bacaan referensi' : (n.topics || []).length
            ? `${n.topics.length} topik · ${n.topics.length * 5} sesi latihan`
            : `${(n.sections || []).length} bagian · ${(n.questions || []).length} soal`}
          <span class="lesson-card-status" data-status-for="${n.slug}"></span>
        </div>
      </div>`;
  }

  function questionRow(code) {
    const found = Curriculum.question(code);
    if (!found) return '';
    const { q } = found;
    const plain = q.prompt.replace(/<[^>]+>/g, '');
    return `
      <button class="qbank-row" onclick="Drawer.openQuestion('${q.code}')">
        <span class="qbank-code">${q.code}</span>
        <span class="quiz-diff-badge diff-${q.difficulty}">${DIFF_LABEL[q.difficulty] || q.difficulty}</span>
        <span class="qbank-prompt">${plain.length > 110 ? plain.slice(0, 110) + '…' : plain}</span>
        ${(q.graphs || []).length ? `<span class="qbank-graph" title="Pembahasan punya grafik interaktif">${Icon('sliders')}</span>` : ''}
      </button>`;
  }

  function render() {
    const box = document.getElementById('lesson-catalogue');
    if (!box) return;
    // Kurikulum 4 level kini dipelajari lewat tab "Kelas Interaktif" (Lessons, lessons.js).
    box.innerHTML = Curriculum.documents.map((doc) => `
      <section class="doc-section">
        <header class="doc-header">
          <span class="doc-icon">${Icon(CAT_ICON[doc.category] || 'doc')}</span>
          <div>
            <div class="doc-filename">${doc.filename}</div>
            <h3 class="doc-title">${doc.title}</h3>
            ${doc.subtitle ? `<p class="doc-sub">${doc.subtitle}</p>` : ''}
          </div>
        </header>
        ${doc.category === 'soal' || doc.category === 'buku'
          ? `<div class="qbank-list">${doc.items.map(questionRow).join('')}</div>`
          : `<div class="lesson-grid">${doc.items.map((slug) => Curriculum.node(slug)).filter(Boolean).map(nodeCard).join('')}</div>`}
      </section>`).join('');
    refreshStates();
  }

  function refreshStates() {
    const tree = Curriculum.tree;
    document.querySelectorAll('[data-status-for]').forEach((el) => {
      const slug = el.dataset.statusFor;
      if (!tree.find((n) => n.slug === slug)) { el.textContent = ''; return; }
      const st = State.nodeStatus(slug, tree);
      el.className = `lesson-card-status status-${st === 'completed' ? 'done' : st}`;
      el.innerHTML = st === 'completed' ? '✓ Selesai' : st === 'active' ? '▶ Aktif' : `${Icon('lock')} Kuis terkunci`;
    });
  }

  return { render, refreshStates };
})();

/* ════════════════════════════════════════════════════════════════
   LESSON RENDERING — bagian materi + grafik interaktif
   ════════════════════════════════════════════════════════════════ */
function renderSections(container, node) {
  container.innerHTML = '';
  if (node.source) {
    container.insertAdjacentHTML('beforeend', `<div class="source-tag">${Icon('doc')} Sumber: ${node.source.filename}</div>`);
  }
  (node.sections || []).forEach((sec) => {
    const block = document.createElement('div');
    block.className = 'lesson-block';
    block.innerHTML = `<h4>${sec.heading}</h4>${sec.source ? `<div class="source-tag">${Icon('doc')} Dari berkas: ${sec.source}</div>` : ''}<div class="lesson-body">${sec.body_html}</div>`;
    container.appendChild(block);
    if ((sec.graphs || []).length) {
      const g = document.createElement('div');
      g.className = 'lesson-graphs';
      block.appendChild(g);
      GraphLab.mountList(g, sec.graphs);
    }
  });
}

/**
 * Fisher-Yates shuffle: salinan acak dari `arr` (array asli tidak diubah).
 * Mechanism: dari elemen terakhir ke depan, tukar elemen i dengan elemen acak j ∈ [0, i],
 * sehingga setiap urutan punya peluang sama (O(n)).
 */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ════════════════════════════════════════════════════════════════
   QUIZ ENGINE — hint bertahap + pembahasan lengkap dengan grafik slider
   Mode 'level'   : kuis node skill tree (membuka node berikutnya).
   Mode 'practice': satu soal dari Bank Soal (tanpa XP/nyawa).
   ════════════════════════════════════════════════════════════════ */
const QuizEngine = (() => {
  let nodeSlug = null;
  let questions = [];
  let idx = 0;
  let hintsUsed = 0;
  let answered = false;
  let mode = 'level';      // 'level' | 'practice' | 'session'
  let answers = [];        // mode session: [{ id, option }] dikirim ke server di akhir sesi
  let tally = { ok: 0, bad: 0 };   // penghitung benar/salah sesi berjalan (semua mode kecuali 'practice')
  let history = [];        // semua mode kecuali 'practice': [{ q, chosen, strokes }] untuk tab Pembahasan & arsip riwayat
  let startedAt = 0;       // mulai sesi/kuis, untuk durasi di Riwayat Pengerjaan

  /**
   * Pil penghitung benar/salah di samping progress bar. Warnanya mengikuti titik hasil
   * di papan skor Ranked (.duel-dots i.ok/.bad): hijau --clr-growth, merah --clr-danger.
   */
  function tallyHTML() {
    return `<div class="quiz-tally" id="quiz-tally">
        <span class="qt qt-ok" title="Jawaban benar" aria-label="${tally.ok} benar">${Icon('check')}<b>${tally.ok}</b></span>
        <span class="qt qt-bad" title="Jawaban salah" aria-label="${tally.bad} salah">${Icon('x')}<b>${tally.bad}</b></span>
      </div>`;
  }

  /** Tambah satu ke penghitung dan perbarui pilnya langsung, tanpa menunggu soal berikutnya. */
  function countAnswer(isCorrect) {
    if (mode === 'practice') return;
    tally[isCorrect ? 'ok' : 'bad']++;
    const box = document.getElementById('quiz-tally');
    if (!box) return;
    box.outerHTML = tallyHTML();
    document.getElementById('quiz-tally')?.querySelector(isCorrect ? '.qt-ok' : '.qt-bad')?.classList.add('bump');
  }

  /** Hint = langkah pembahasan kecuali langkah terakhir (agar jawaban tidak langsung bocor). */
  function hintsOf(q) {
    const steps = q.steps || [];
    if (steps.length > 1) return steps.slice(0, -1);
    return q.explanation ? [q.explanation] : [];
  }

  function pembahasanHTML(q) {
    return `
      <div class="pembahasan" id="pembahasan">
        <h5>${Icon('book')} Pembahasan</h5>
        <ol class="steps-list">${(q.steps || []).map((s) => `<li>${s}</li>`).join('')}</ol>
        <div class="answer-box"><strong>Jawaban:</strong> ${q.answer || ''}</div>
        ${q.explanation ? `<p class="expl-note">${Icon('chat')} ${q.explanation}</p>` : ''}
        ${(q.graphs || []).length ? `
          <div class="pembahasan-graphs" id="pembahasan-graphs">
            <p class="graph-hint">${Icon('sliders')} Geser slider buat ngubah variabelnya. Grafik soal tetap tampil sebagai bayangan abu-abu,
            dan tombol <b>${Icon('pin')} Pin</b> nyimpen kondisi buat dibandingin.</p>
          </div>` : ''}
        <div class="source-tag">${Icon('doc')} ${q.source || 'Soal acak khusus akunmu'} · ${q.code}</div>
      </div>`;
  }

  function render() {
    const container = document.getElementById('quiz-container');
    if (!container) return;

    if (!questions.length) {
      QuizBoard.hide();
      container.innerHTML = `
        <div class="level-complete">
          <div class="trophy-anim">${Icon('book')}</div>
          <h3>Tahap ini isinya materi aja</h3>
          <p>Belum ada soal latihan buat tahap ini. Tandai selesai kalau materinya udah kamu baca.</p>
          <button class="btn btn-growth btn-lg" onclick="QuizEngine.finish()">✓ Tandai Selesai</button>
        </div>`;
      return;
    }
    if (idx >= questions.length) {
      QuizBoard.hide();
      if (mode === 'session') { Practice.finish(answers); return; }
      if (mode === 'free') { FreePractice.finish(answers); return; }
      showComplete();
      return;
    }

    const q = questions[idx];
    const hints = hintsOf(q);
    const progress = Math.round((idx / questions.length) * 100);
    answered = false;
    hintsUsed = 0;

    container.innerHTML = `
      <div class="quiz-wrap">
        ${mode !== 'practice' ? `<div class="quiz-progress-row">
          <div class="quiz-progress-bar"><div class="quiz-progress-fill" style="width:${progress}%"></div></div>
          ${tallyHTML()}
        </div>` : ''}
        <div class="quiz-meta">
          <span class="quiz-num">${mode !== 'practice' ? `Soal ${idx + 1} dari ${questions.length} · ` : ''}${q.code}</span>
          <span class="quiz-diff-badge diff-${q.difficulty}">${q.difficulty_label || DIFF_LABEL[q.difficulty] || q.difficulty}</span>
        </div>
        <div class="quiz-prompt">${q.prompt}</div>

        <div class="options-list" id="options-list">
          ${q.options.map((o, i) => `
            <button class="option-btn" id="opt-${i}" onclick="QuizEngine.select(${i})">
              <span class="opt-letter">${'ABCDEF'[i]}</span>
              <span>${o.text}</span>
            </button>`).join('')}
        </div>

        <div class="quiz-actions">
          ${hints.length ? `<button class="btn btn-accent btn-sm" id="btn-hint" onclick="QuizEngine.showNextHint()">
            ${Icon('bulb')} Minta hint (${hints.length} tersedia)</button>` : ''}
          <button class="btn btn-primary" id="btn-submit" onclick="QuizEngine.submit()" disabled>${Icon('check')} Jawab</button>
        </div>

        <div class="hint-section" id="hint-section"></div>
        <div id="pembahasan-slot"></div>
      </div>`;

    hideFeedback();
    QuizBoard.show(q.id || q.code);
    // Tur panduan layar soal: sekali, saat soal pertama sesi latihan / Mode Latihan tampil
    if (idx === 0 && (mode === 'session' || mode === 'free') && typeof Tour !== 'undefined') Tour.maybe('quiz', { mode });
  }

  function revealPembahasan(q) {
    const slot = document.getElementById('pembahasan-slot');
    if (!slot || slot.childElementCount) return;
    slot.innerHTML = pembahasanHTML(q);
    document.getElementById('btn-reveal')?.remove();
    const g = document.getElementById('pembahasan-graphs');
    if (g) GraphLab.mountList(g, q.graphs);
  }

  function finishNode() {
    if (mode !== 'level' || !nodeSlug) return;
    State.completeNode(nodeSlug, Curriculum.nextOf(nodeSlug));
  }

  function showComplete() {
    const container = document.getElementById('quiz-container');
    if (!container) return;
    // Kuis level dinilai di browser; arsipnya ditandai begitu di Riwayat Latihan (history.js).
    LevelHistory?.saveLocal('level', Curriculum.node(nodeSlug)?.title || 'Kuis level', history, startedAt);
    SFX.fanfare();
    Confetti.burst();
    Mascot.setMood('celebrate', `${Icon('trophy')} Mantap, level ini udah kamu taklukin.`);
    finishNode();
    const next = Curriculum.nextOf(nodeSlug);
    container.innerHTML = `
      <div class="level-complete">
        <div class="trophy-anim">${Icon('trophy')}</div>
        <h3>Level Selesai!</h3>
        <p>${next ? 'Tahap berikutnya udah kebuka!' : 'Semua tahap di jalur ini beres!'} XP kamu dapat dari sesi latihan tiap topik.</p>
        <button class="btn btn-growth btn-lg" onclick="Drawer.close(); Nav.go('levelup');">Balik ke Skill Tree ${Icon('map')}</button>
      </div>`;
  }

  return {
    start(slug, qs, m = 'level') {
      nodeSlug = slug;
      // Mode session sudah diacak server (urutan harus sama saat dinilai), jadi tidak dikocok ulang.
      // Mode lain: kocok urutan soal (level) dan opsi; benar/salah dicek lewat is_correct, bukan posisi.
      questions = (qs || []).map((q) => (m === 'session' ? q : { ...q, options: shuffle(q.options || []) }));
      if (m === 'level') questions = shuffle(questions);
      mode = m;
      idx = 0;
      answers = [];
      history = [];
      tally = { ok: 0, bad: 0 };      // level/sesi/latihan baru selalu mulai dari 0 benar, 0 salah
      startedAt = Date.now();
      render();
    },

    select(i) {
      if (answered) return;
      SFX.click();
      document.querySelectorAll('#options-list .option-btn').forEach((b, j) => b.classList.toggle('selected', j === i));
      const btn = document.getElementById('btn-submit');
      if (btn) { btn.dataset.sel = i; btn.removeAttribute('disabled'); }
    },

    submit() {
      if (answered) return;
      const btn = document.getElementById('btn-submit');
      if (!btn || btn.disabled) return;
      const sel = parseInt(btn.dataset.sel, 10);
      const q = questions[idx];
      const correct = q.options.findIndex((o) => o.is_correct);
      answered = true;
      if (mode === 'session') answers.push({ id: q.id, option: q.options[sel].id });
      // Mode sesi: coretan papan tulis soal ini ikut dicatat untuk Riwayat Pengerjaan (history.js).
      if (mode !== 'practice') history.push({ q, chosen: sel, strokes: QuizBoard.strokes() });
      if (mode === 'free') answers.push({ id: q.id, topic: q.topic, correct: sel === correct });
      countAnswer(sel === correct);
      btn.disabled = true;
      const hintBtn = document.getElementById('btn-hint');
      if (hintBtn) hintBtn.disabled = true;

      document.querySelectorAll('#options-list .option-btn').forEach((b, j) => {
        if (j === correct) b.classList.add('correct');
        else if (j === sel) b.classList.add('incorrect');
        b.disabled = true;
      });
      revealPembahasan(q);

      const isLast = idx + 1 >= questions.length;
      const actionLabel = mode === 'practice' ? 'Tutup' : isLast ? 'Selesai ➔' : 'Lanjut ➔';
      if (sel === correct) {
        SFX.correct();
        Mascot.setMood('celebrate', `${Icon('sparkle')} Bener! Coba geser slider di pembahasannya.`);
        showFeedback(true, 'Jawaban Tepat!',
          `Jawaban: ${q.answer}`, actionLabel);
      } else {
        SFX.wrong();
        // Nyawa tidak berkurang per soal: hanya saat gagal lulus satu sesi (dinilai server).
        Mascot.setMood('comfort', 'Gapapa, salah itu bagian dari belajar. Cek pembahasannya, ya.');
        showFeedback(false, 'Belum tepat',
          'Cek pembahasan step-by-step di atas.', actionLabel);
      }
    },

    nextQuestion() {
      hideFeedback();
      if (mode === 'practice') { Drawer.close(); return; }
      idx++;
      render();
      document.querySelector('.drawer-body')?.scrollTo({ top: 0, behavior: 'smooth' });
    },

    finish() {
      finishNode();
      SFX.fanfare();
      Mascot.setMood('celebrate', `${Icon('book')} Materi selesai. Tahap berikutnya udah kebuka.`);
      Drawer.close();
      Nav.go('levelup');
    },

    showNextHint() {
      const q = questions[idx];
      const hints = q ? hintsOf(q) : [];
      if (!q || hintsUsed >= hints.length) return;
      SFX.hint();
      const card = document.createElement('div');
      card.className = 'hint-card open';
      card.innerHTML = `
        <div class="hint-card-header" onclick="this.parentElement.classList.toggle('open')">
          <span>${Icon('bulb')} Hint ${hintsUsed + 1}/${hints.length}</span>
          <span style="font-size:.75rem;color:var(--clr-muted);">▾</span>
        </div>
        <div class="hint-card-body">${hints[hintsUsed]}</div>`;
      document.getElementById('hint-section').appendChild(card);
      hintsUsed++;
      const hintBtn = document.getElementById('btn-hint');
      if (hintBtn) {
        const left = hints.length - hintsUsed;
        hintBtn.innerHTML = left > 0 ? `${Icon('bulb')} Hint berikutnya (${left} lagi)` : `${Icon('x')} Hint udah habis`;
        if (left === 0) hintBtn.disabled = true;
      }
      Mascot.setMood('thinking', 'Semoga hint-nya ngebantu!');
    },

    /** Mode latihan: tampilkan pembahasan tanpa menjawab. */
    /** Soal yang sudah dijawab beserta pilihan pengguna (untuk tab Pembahasan di layar hasil). */
    history: () => history.slice(),

    /** Waktu mulai kuis/sesi berjalan (ms epoch), dipakai menghitung durasi di riwayat. */
    startedAt: () => startedAt,

    reveal() {
      const q = questions[idx];
      if (q) revealPembahasan(q);
    },
  };
})();

function showFeedback(success, title, body, actionLabel = 'Lanjut ➔') {
  const bar = document.getElementById('feedback-bar');
  const ttl = document.getElementById('feedback-title');
  const bdy = document.getElementById('feedback-body');
  const btn = document.getElementById('feedback-action-btn');
  if (!bar) return;
  bar.className = `feedback-bar shown ${success ? 'success' : 'error'}`;
  if (ttl) { ttl.textContent = title; ttl.className = success ? 'success-text' : 'error-text'; }
  if (bdy) bdy.innerHTML = body;
  if (btn) btn.textContent = actionLabel;
}
function hideFeedback() {
  const bar = document.getElementById('feedback-bar');
  if (bar) bar.className = 'feedback-bar';
}

/* ════════════════════════════════════════════════════════════════
   DRAWER — Panel materi/kuis
   ════════════════════════════════════════════════════════════════ */
const Drawer = (() => {
  let current = null;      // slug node
  let quizMode = 'level';  // 'level' | 'practice' | 'locked' | 'none'
  let practiceCode = null;

  function setHeader(badge, title, sub) {
    document.getElementById('drawer-badge').textContent = badge || '';
    document.getElementById('drawer-title').textContent = title || '';
    document.getElementById('drawer-sub').textContent = sub || '';
  }

  function setTabs(materiLabel, kuisLabel) {
    const tabs = document.querySelectorAll('.drawer-tab');
    tabs[0].innerHTML = materiLabel;
    tabs[0].hidden = !materiLabel;
    tabs[1].innerHTML = kuisLabel || '';
    tabs[1].hidden = !kuisLabel;
  }

  function show() {
    document.getElementById('lesson-drawer').classList.add('open');
    document.querySelector('.drawer-body')?.scrollTo({ top: 0 });
  }

  return {
    /** Dipakai modul Practice (practice.js) untuk mengisi header/tab drawer. */
    ui: { setHeader, setTabs, show },
    setMode(m) { quizMode = m; },

    /**
     * Membuka node. Dari skill tree node terkunci ditolak; dari katalog (browse)
     * materi selalu bisa dibaca, tetapi kuis tetap terkunci.
     * Node kurikulum baru (punya topik) ditangani Practice.openNode().
     */
    open(slug, opts = {}) {
      const node = Curriculum.node(slug);
      if (!node) return;
      const isRef = node.kind === 'reference';
      const status = isRef ? 'active' : State.nodeStatus(slug, Curriculum.tree);

      if (status === 'locked' && !opts.browse) {
        SFX.wrong();
        Mascot.setMood('comfort', `${Icon('lock')} Beresin tahap sebelumnya dulu buat buka ini.`);
        const el = document.getElementById(`node-${slug}`);
        if (el) { el.classList.add('node-shake'); setTimeout(() => el.classList.remove('node-shake'), 500); }
        return;
      }

      current = slug;
      practiceCode = null;
      if ((node.topics || []).length) {
        quizMode = 'topic';
        Practice.openNode(node, { locked: status === 'locked' });
        return;
      }
      quizMode = isRef ? 'none' : status === 'locked' ? 'locked' : 'level';
      SFX.click();
      setHeader(node.badge_label, node.title, node.subtitle);
      setTabs(`${Icon('book')} Materi`, isRef ? '' : `${Icon('target')} Kuis (${(node.questions || []).length} soal)`);
      renderSections(document.getElementById('drawer-lesson-content'), node);
      const startBtn = document.getElementById('drawer-start-quiz');
      if (startBtn) startBtn.hidden = isRef;
      this.switchTab('materi');
      show();
      Mascot.setMood('wave', `Masuk ke <strong>${node.title}</strong>. Baca materinya dulu, ya.`);
    },

    /** Bank Soal: buka satu soal beserta pembahasannya. */
    openQuestion(code) {
      const found = Curriculum.question(code);
      if (!found) return;
      const { q, node } = found;
      current = node.slug;
      practiceCode = code;
      quizMode = 'practice';
      SFX.click();
      setHeader(`Bank Soal · ${q.code}`, q.source, `Latihan dari ${node.title}`);
      setTabs('', `${Icon('target')} Soal & Pembahasan`);
      this.switchTab('kuis');
      show();
    },

    /** Tutup drawer. false bila dibatalkan (sesi latihan yang berjalan tidak jadi ditinggalkan). */
    close() {
      if (!Practice.confirmLeave()) return false;
      QuizBoard.hide();
      document.getElementById('lesson-drawer').classList.remove('open');
      hideFeedback();
      SFX.click();
      return true;
    },

    switchTab(tab) {
      document.querySelectorAll('.drawer-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
      hideFeedback();
      QuizBoard.hide();
      if (tab !== 'kuis') return;

      const node = Curriculum.node(current);
      const container = document.getElementById('quiz-container');
      if (quizMode === 'topic') {
        Practice.renderSessions();
      } else if (quizMode === 'free') {
        FreePractice.renderQuiz();
      } else if (quizMode === 'practice') {
        const { q } = Curriculum.question(practiceCode);
        QuizEngine.start(current, [q], 'practice');
        const actions = container.querySelector('.quiz-actions');
        if (actions) actions.insertAdjacentHTML('beforeend',
          '<button class="btn btn-outline btn-sm" id="btn-reveal" onclick="QuizEngine.reveal()">' + Icon('eye') + ' Lihat pembahasan</button>');
      } else if (quizMode === 'locked') {
        container.innerHTML = `
          <div class="level-complete">
            <div class="trophy-anim">${Icon('lock')}</div>
            <h3>Kuisnya masih dikunci</h3>
            <p>Beresin tahap sebelumnya di Skill Tree dulu. Soalnya tetap bisa kamu latih lewat Bank Soal di Kurikulum.</p>
          </div>`;
      } else if (node) {
        QuizEngine.start(current, node.questions || [], 'level');
      }
    },

    get current() { return current; },
  };
})();

/* ════════════════════════════════════════════════════════════════
   REVIEW — tab Ringkasan & Pembahasan di layar hasil (sesi Skill Tree
   dan Latihan Bebas). Setiap soal bisa dibuka: jawabanmu, jawaban benar,
   langkah pembahasan, catatan konsep, dan grafik slider (dimuat saat dibuka).
   ════════════════════════════════════════════════════════════════ */
const Review = (() => {
  let items = [];

  const rightIndex = (q) => q.options.findIndex((o) => o.is_correct);

  function itemHTML({ q, chosen }, i) {
    const right = rightIndex(q);
    const ok = chosen === right;
    return `
      <details class="rv-item ${ok ? 'ok' : 'bad'}" data-i="${i}" ontoggle="Review.mountGraphs(this)">
        <summary>
          <span class="rv-num">${i + 1}</span>
          <span class="rv-status">${ok ? `${Icon('check')} Benar` : `${Icon('x')} Salah`}</span>
          ${q.topic ? `<span class="rv-topic">${q.topic}</span>` : ''}
          <span class="rv-code">${q.code || ''}</span>
        </summary>
        <div class="quiz-prompt">${q.prompt}</div>
        <ul class="rv-options">${q.options.map((o, j) => `
          <li class="${j === right ? 'is-right' : ''} ${j === chosen && !ok ? 'is-wrong' : ''}">
            <span class="opt-letter">${'ABCDEF'[j]}</span><span>${o.text}</span>
            ${j === right ? '<b class="rv-tag">✓ Jawaban benar</b>' : ''}${j === chosen && !ok ? '<b class="rv-tag">✗ Jawabanmu</b>' : ''}
          </li>`).join('')}
        </ul>
        <div class="pembahasan">
          <h5>${Icon('book')} Pembahasan</h5>
          <ol class="steps-list">${(q.steps || []).map((st) => `<li>${st}</li>`).join('')}</ol>
          <div class="answer-box"><strong>Jawaban:</strong> ${q.answer || ''}</div>
          ${q.explanation ? `<p class="expl-note">${Icon('chat')} ${q.explanation}</p>` : ''}
          ${(q.graphs || []).length ? '<div class="rv-graphs"></div>' : ''}
        </div>
      </details>`;
  }

  return {
    /** Bungkus HTML ringkasan dengan tab Ringkasan & Pembahasan untuk soal-soal di `history`. */
    tabs(summaryHTML, history) {
      items = history || [];
      const wrong = items.filter((h) => h.chosen !== rightIndex(h.q)).length;
      if (!items.length) return summaryHTML;
      return `
        <div class="rv-tabs">
          <button class="rv-tab active" data-pane="sum" onclick="Review.show('sum')">${Icon('graph')} Ringkasan</button>
          <button class="rv-tab" data-pane="rev" onclick="Review.show('rev')">${Icon('book')} Pembahasan (${items.length} soal${wrong ? `, ${wrong} salah` : ''})</button>
        </div>
        <div class="rv-pane active" id="rv-pane-sum">${summaryHTML}</div>
        <div class="rv-pane" id="rv-pane-rev">
          <div class="rv-toolbar">
            <label><input type="checkbox" onchange="Review.onlyWrong(this.checked)"> Cuma yang salah</label>
            <button class="btn btn-outline btn-sm" onclick="Review.openAll()">Buka semua</button>
          </div>
          ${items.map(itemHTML).join('')}
        </div>`;
    },
    show(pane) {
      document.querySelectorAll('.rv-tab').forEach((t) => t.classList.toggle('active', t.dataset.pane === pane));
      document.querySelectorAll('.rv-pane').forEach((p) => p.classList.toggle('active', p.id === `rv-pane-${pane}`));
      document.querySelector('.drawer-body')?.scrollTo({ top: 0 });
      SFX.click();
    },
    onlyWrong(on) {
      document.querySelectorAll('.rv-item.ok').forEach((el) => { el.hidden = on; });
    },
    openAll() {
      document.querySelectorAll('.rv-item').forEach((el) => { if (!el.hidden) el.open = true; });
    },
    /** Grafik slider baru dibuat saat soal dibuka, agar daftar panjang tetap ringan. */
    mountGraphs(el) {
      if (!el.open) return;
      const box = el.querySelector('.rv-graphs');
      if (box && !box.childElementCount) GraphLab.mountList(box, items[+el.dataset.i].q.graphs);
    },
  };
})();

/* ════════════════════════════════════════════════════════════════
   DIAGNOSTIC MODAL — soal dari /api/diagnostic/, dinilai di server
   ════════════════════════════════════════════════════════════════ */
const DiagnosticModal = (() => {
  let step = 0;
  let qs = [];
  let answers = [];

  function container() { return document.getElementById('diag-content'); }

  function render() {
    const q = qs[step];
    const pct = Math.round((step / qs.length) * 100);
    container().innerHTML = `
      <h3 class="diag-title">${Icon('flask')} Tes Diagnostik</h3>
      <p class="diag-sub">Soal ${step + 1} dari ${qs.length} · <span class="quiz-diff-badge diff-${q.difficulty}">${q.difficulty_label}</span></p>
      <div class="quiz-progress-bar" style="margin-bottom:1.5rem;"><div class="quiz-progress-fill" style="width:${pct}%;"></div></div>
      <div class="quiz-prompt">${q.prompt}</div>
      <div class="options-list">
        ${q.options.map((o, i) => `
          <button class="option-btn" data-opt="${o.id}" onclick="DiagnosticModal.select(${i})">
            <span class="opt-letter">${'ABCDEF'[i]}</span><span>${o.text}</span>
          </button>`).join('')}
      </div>
      <div style="text-align:right;margin-top:1rem;">
        <button class="btn btn-accent" id="diag-submit" onclick="DiagnosticModal.submit()" disabled>Jawab &amp; Lanjut ➔</button>
      </div>`;
  }

  async function finish() {
    container().innerHTML = '<p class="loading-text">Menilai jawaban…</p>';
    const faculty = State.get().faculty;
    let result;
    try {
      const res = await fetch('/api/diagnostic/submit/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faculty, answers }),
      });
      result = await res.json();
      if (result.status !== 'success') throw new Error(result.message);
    } catch (err) {
      container().innerHTML = `<p class="loading-text">Gagal menilai: ${err.message}</p>`;
      return;
    }

    const cls = { weak_foundation: 'warning', ready_for_calculus: 'ready', mastery: 'mastery' }[result.evaluation] || 'ready';
    if (result.evaluation === 'weak_foundation') {
      Mascot.setMood('comfort', 'Santai, kita kuatin fondasinya dulu, ya!');
    } else {
      Mascot.setMood('celebrate', 'Kamu udah siap! Selamat belajar kalkulus!');
      SFX.fanfare(); Confetti.burst();
    }
    if (result.recommended_node) State.startFrom(result.recommended_node, Curriculum.tree);

    container().innerHTML = `
      <div style="text-align:center;padding:1rem 0 .5rem;">
        <div style="font-size:3rem;margin-bottom:.75rem;">${Icon('sparkle')}</div>
        <h3 class="diag-title">Evaluasi Selesai!</h3>
        <div class="diag-result-card ${cls}" style="margin:1.25rem 0;text-align:left;"><p>${result.message}</p></div>
        <div class="diag-summary">
          ${result.results.map((r) => `
            <div>${r.code} (${r.difficulty_label || r.difficulty}):
              <strong style="color:${r.is_correct ? 'var(--clr-growth)' : 'var(--clr-danger)'}">${r.is_correct ? `${Icon('check')} Benar` : `${Icon('x')} Salah`}</strong>
              — Jawaban: ${r.answer || ''}</div>`).join('')}
        </div>
        <button class="btn btn-primary btn-lg" style="margin-top:1.25rem;" onclick="DiagnosticModal.close(); Nav.go('levelup');">
          Lihat Skill Tree ${Icon('map')}
        </button>
      </div>`;
  }

  return {
    async open() {
      step = 0; answers = []; qs = [];
      document.getElementById('diagnostic-modal').classList.add('open');
      container().innerHTML = '<p class="loading-text">Menyiapkan soal…</p>';
      SFX.click();
      Mascot.setMood('thinking', 'Yuk cek kemampuan dasarmu. Santai aja.');
      try {
        const res = await fetch(`/api/diagnostic/?faculty=${encodeURIComponent(State.get().faculty)}`);
        qs = (await res.json()).questions || [];
      } catch (_) { qs = []; }
      if (!qs.length) { container().innerHTML = '<p class="loading-text">Soal diagnostiknya belum tersedia.</p>'; return; }
      render();
    },
    close() {
      document.getElementById('diagnostic-modal').classList.remove('open');
      SFX.click();
    },
    select(i) {
      SFX.click();
      container().querySelectorAll('.option-btn').forEach((b, j) => b.classList.toggle('selected', j === i));
      const sb = document.getElementById('diag-submit');
      if (sb) { sb.dataset.sel = i; sb.removeAttribute('disabled'); }
    },
    submit() {
      const sb = document.getElementById('diag-submit');
      if (!sb || sb.disabled) return;
      const q = qs[step];
      answers.push({ code: q.code, option_id: q.options[parseInt(sb.dataset.sel, 10)].id });
      step++;
      if (step < qs.length) render();
      else finish();
    },
  };
})();

/* ════════════════════════════════════════════════════════════════
   CONFETTI — Canvas particle burst
   ════════════════════════════════════════════════════════════════ */
const Confetti = (() => ({
  burst() {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#2563EB', '#16A34A', '#F97316', '#D97706', '#EC4899', '#38BDF8'];
    const pts = Array.from({ length: 80 }, () => ({
      x: canvas.width / 2, y: canvas.height / 2,
      vx: (Math.random() - .5) * 14,
      vy: (Math.random() - .9) * 15,
      r: Math.random() * 6 + 3,
      color: colors[Math.floor(Math.random() * colors.length)],
      angle: Math.random() * 6,
    }));

    let f = 0;
    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pts.forEach(p => {
        p.vy += .35; p.x += p.vx; p.y += p.vy; p.angle += .08;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * .5);
        ctx.restore();
      });
      if (++f < 110) requestAnimationFrame(draw);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    draw();
  }
}))();

/* ════════════════════════════════════════════════════════════════
   LEVEL UP — kartu perayaan saat XP sesi membuat level naik
   (level dihitung server dari total XP, lihat gamification/leveling.py)
   ════════════════════════════════════════════════════════════════ */
const LevelUp = (() => ({
  show(level, gems = 0) {
    if (!level) return;
    document.querySelector('.levelup-overlay')?.remove();
    const el = document.createElement('div');
    el.className = 'levelup-overlay';
    el.innerHTML = `
      <div class="levelup-card" role="dialog" aria-modal="true" aria-labelledby="levelup-title">
        <div class="levelup-badge"><small>Level</small>${level.level}</div>
        <h3 id="levelup-title">Naik ke Level ${level.level}!</h3>
        ${gems ? `<p class="levelup-gems">${Icon('diamond')} +${gems} diamond</p>` : ''}
        <p>Butuh ${level.need - level.into} XP lagi untuk Level ${level.level + 1}.</p>
        <button type="button" class="btn btn-growth">Mantap! ➔</button>
      </div>`;
    const close = () => el.remove();
    el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('button')) close(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    document.body.appendChild(el);
    el.querySelector('button').focus();
    SFX.fanfare();
    Confetti.burst();
  },
}))();

/* ════════════════════════════════════════════════════════════════
   FOCUS GUARD — anti-curang: deteksi keluar tab/jendela saat soal dinilai
   (sesi skill tree di practice.js, duel ranked di duel.js)
   ════════════════════════════════════════════════════════════════ */
/**
 * Mechanism: "keluar" = tab tersembunyi (pindah tab, minimize, layar terkunci) ATAU jendela
 * kehilangan fokus (klik jendela lain, mis. chatbot di split-screen). Satu kali keluar dilaporkan
 * sekali ke setiap pengawas sampai pengguna kembali. Hukumannya diputuskan server
 * (sessions.leave_tab / duel.leave_tab); modul ini hanya mendeteksi dan menampilkan peringatan.
 * Pengawas: { leave(), unload() } — unload dipanggil saat halaman ditutup/dimuat ulang.
 */
const FocusGuard = (() => {
  const watchers = new Set();
  let away = false;
  let muted = 0;

  function leave() {
    if (away || muted || !watchers.size) return;
    away = true;
    watchers.forEach((w) => w.leave());
  }
  function back() {
    if (!document.hidden && document.hasFocus()) away = false;
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? leave() : back()));
  window.addEventListener('blur', leave);
  window.addEventListener('focus', back);
  window.addEventListener('pagehide', () => watchers.forEach((w) => w.unload?.()));

  return {
    /** Mulai mengawasi; mengembalikan fungsi untuk berhenti. */
    watch(w) {
      watchers.add(w);
      return () => watchers.delete(w);
    },
    /** window.confirm yang tidak dihitung sebagai keluar tab (dialog bisa membuat jendela blur). */
    confirm(message) {
      muted += 1;
      try { return window.confirm(message); } finally { setTimeout(() => { muted -= 1; }, 300); }
    },
    /** Kartu peringatan di atas semua layar (termasuk duel). */
    warn(title, text) {
      document.querySelector('.tabwarn-overlay')?.remove();
      const el = document.createElement('div');
      el.className = 'levelup-overlay tabwarn-overlay';
      el.innerHTML = `
        <div class="levelup-card" role="alertdialog" aria-modal="true" aria-labelledby="tabwarn-title">
          <div class="tabwarn-icon" aria-hidden="true">${Icon('warning')}</div>
          <h3 id="tabwarn-title">${title}</h3>
          <p>${text}</p>
          <button type="button" class="btn btn-accent">Oke, lanjut</button>
        </div>`;
      el.addEventListener('click', (e) => { if (e.target.closest('button')) el.remove(); });
      document.body.appendChild(el);
      el.querySelector('button').focus();
      SFX.wrong();
    },
    dismiss() { document.querySelector('.tabwarn-overlay')?.remove(); },
  };
})();

/* ════════════════════════════════════════════════════════════════
   BOOT
   ════════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  State.updateHUD();
  Curriculum.load(State.get().faculty);
  SFX.toggle(); SFX.toggle(); // init sound state from saved
});
