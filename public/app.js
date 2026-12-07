(() => {
  "use strict";

  // ------------------------------------------------------------------
  //  Ayarlar ve API
  // ------------------------------------------------------------------
  const CFG = window.CEKILIS_CONFIG || {};
  const API_URL = String(CFG.SUPABASE_URL || "").replace(/\/+$/, "");
  const API_KEY = String(CFG.SUPABASE_ANON_KEY || "");
  const POLL_MS = 3000;

  async function api(fn, args) {
    const headers = { "Content-Type": "application/json", apikey: API_KEY };
    // Eski tip (JWT) anahtarlar Authorization başlığında da gönderilir.
    if (API_KEY.startsWith("eyJ")) headers.Authorization = "Bearer " + API_KEY;
    let res;
    try {
      res = await fetch(`${API_URL}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers,
        body: JSON.stringify(args || {}),
      });
    } catch (e) {
      throw new Error("Bağlantı kurulamadı. İnternetini kontrol edip tekrar dene.");
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = text; }
    }
    if (!res.ok) {
      const msg = (data && data.message) || "Bir hata oluştu, tekrar dene.";
      const err = new Error(msg === "NOT_MEMBER" ? "Bu odada kaydın bulunamadı." : msg);
      err.code = msg;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------
  //  Yerel kayıt (her cihazın gizli token'ı)
  // ------------------------------------------------------------------
  const STORE_KEY = "yilbasiCekilisi.rooms";
  const store = {
    all() {
      try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
    },
    get(code) { return this.all()[code] || null; },
    set(code, entry) {
      const all = this.all();
      all[code] = Object.assign({}, all[code], entry, { at: Date.now() });
      localStorage.setItem(STORE_KEY, JSON.stringify(all));
    },
    remove(code) {
      const all = this.all();
      delete all[code];
      localStorage.setItem(STORE_KEY, JSON.stringify(all));
    },
  };

  // ------------------------------------------------------------------
  //  Yardımcılar
  // ------------------------------------------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function roomLink(code) {
    const u = new URL(location.href);
    u.search = "";
    u.hash = "";
    u.searchParams.set("oda", code);
    return u.toString();
  }

  function formatDate(iso) {
    if (!iso) return "";
    const [y, m, d] = String(iso).split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric", weekday: "long" });
  }

  function chipsHTML(room) {
    const frag = document.createDocumentFragment();
    if (room.budget) frag.appendChild(chip("💰 Bütçe: " + room.budget, "gold"));
    if (room.gift_date) frag.appendChild(chip("📅 " + formatDate(room.gift_date)));
    return frag;
  }
  function chip(text, extra) {
    const el = document.createElement("span");
    el.className = "chip" + (extra ? " " + extra : "");
    el.textContent = text;
    return el;
  }

  function bind(screen, data) {
    $$("[data-bind]", screen).forEach((el) => {
      const key = el.dataset.bind;
      if (key === "chips") {
        el.replaceChildren(chipsHTML(data));
      } else if (key in data) {
        el.textContent = data[key];
      }
    });
  }

  let toastTimer;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2600);
  }

  function setError(form, msg) {
    const el = $(".error", form);
    if (el) el.textContent = msg || "";
  }

  async function withBusy(btn, fn) {
    if (btn.disabled) return;
    const old = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = "Bekle… ⏳";
    try { return await fn(); }
    finally { btn.disabled = false; btn.innerHTML = old; }
  }

  // ------------------------------------------------------------------
  //  Ekran yönetimi
  // ------------------------------------------------------------------
  let current = { screen: null, code: null };
  let pollTimer = null;

  function show(name) {
    stopPolling();
    $$(".screen").forEach((s) => (s.hidden = s.id !== "screen-" + name));
    $("#loading").hidden = true;
    current.screen = name;
    window.scrollTo(0, 0);
    const first = $(`#screen-${name} input`);
    if (first && name !== "room" && !first.value && matchMedia("(pointer:fine)").matches) first.focus();
  }

  function loading() {
    stopPolling();
    $$(".screen").forEach((s) => (s.hidden = true));
    $("#loading").hidden = false;
  }

  function setUrl(code) {
    const u = new URL(location.href);
    if (code) u.searchParams.set("oda", code);
    else u.searchParams.delete("oda");
    history.replaceState(null, "", u.toString());
  }

  function goHome() {
    current.code = null;
    setUrl(null);
    renderMyRooms();
    show("home");
  }

  $$("[data-go]").forEach((b) =>
    b.addEventListener("click", () => {
      const to = b.dataset.go;
      if (to === "home") goHome();
      else { setUrl(null); show(to); }
    })
  );
  $("#homeLink").addEventListener("click", (e) => { e.preventDefault(); goHome(); });

  function renderMyRooms() {
    const all = store.all();
    const codes = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0)).slice(0, 5);
    const list = $("#myRoomsList");
    list.replaceChildren();
    codes.forEach((code) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = "?oda=" + encodeURIComponent(code);
      const n = document.createElement("span");
      n.textContent = "🎄 " + (all[code].name || "") + " olarak";
      const c = document.createElement("span");
      c.textContent = code;
      a.append(n, c);
      a.addEventListener("click", (e) => { e.preventDefault(); openRoom(code); });
      li.appendChild(a);
      list.appendChild(li);
    });
    $("#myRooms").hidden = codes.length === 0;
  }

  // ------------------------------------------------------------------
  //  Oda oluştur
  // ------------------------------------------------------------------
  $("#createForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const name = form.name.value.trim();
    setError(form);
    if (name.length < 2) return setError(form, "Lütfen adını yaz (en az 2 harf).");
    withBusy($("button[type=submit]", form), async () => {
      try {
        const r = await api("create_room", {
          p_name: name,
          p_budget: form.budget.value.trim() || null,
          p_gift_date: form.gift_date.value || null,
        });
        store.set(r.code, { token: r.token, name: r.name });
        form.reset();
        openRoom(r.code);
      } catch (err) {
        setError(form, err.message);
      }
    });
  });

  // ------------------------------------------------------------------
  //  Kod ile katıl
  // ------------------------------------------------------------------
  const codeInput = $("#joinForm").code;
  codeInput.addEventListener("input", () => {
    codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
  });
  $("#joinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const code = form.code.value.trim();
    setError(form);
    if (!/^\d{4,6}$/.test(code)) return setError(form, "Oda kodu 6 haneli bir sayıdır.");
    withBusy($("button[type=submit]", form), async () => {
      try {
        await openRoom(code, { fromForm: true });
      } catch (err) {
        setError(form, err.message);
      }
    });
  });

  // ------------------------------------------------------------------
  //  İsimle katıl
  // ------------------------------------------------------------------
  $("#nameForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const name = form.name.value.trim();
    setError(form);
    if (name.length < 2) return setError(form, "Lütfen adını yaz (en az 2 harf).");
    withBusy($("button[type=submit]", form), async () => {
      try {
        const r = await api("join_room", { p_code: current.code, p_name: name });
        store.set(r.code, { token: r.token, name: r.name });
        form.reset();
        openRoom(r.code);
      } catch (err) {
        setError(form, err.message);
      }
    });
  });

  // ------------------------------------------------------------------
  //  Odayı aç: token varsa odaya, yoksa isim ekranına
  // ------------------------------------------------------------------
  async function openRoom(code, opts = {}) {
    current.code = code;
    const mine = store.get(code);
    if (mine && mine.token) {
      setUrl(code);
      if (!opts.fromForm) loading();
      return refreshRoom(true);
    }
    // Henüz katılmamış
    let info;
    try {
      if (!opts.fromForm) loading();
      info = await api("room_info", { p_code: code });
    } catch (err) {
      if (opts.fromForm) throw err;
      show("join");
      $("#joinForm").code.value = code;
      setError($("#joinForm"), err.message);
      return;
    }
    setUrl(code);
    if (info.status !== "open") return show("closed");
    const screen = $("#screen-name");
    bind(screen, {
      code: info.code,
      budget: info.budget,
      gift_date: info.gift_date,
      countText: info.count > 0 ? `Şu ana kadar ${info.count} kişi katıldı.` : "",
    });
    setError($("#nameForm"));
    show("name");
  }

  // ------------------------------------------------------------------
  //  Bekleme odası (canlı güncellenir)
  // ------------------------------------------------------------------
  let lastRoom = null;
  let settingsDirty = false;

  async function refreshRoom(first) {
    const code = current.code;
    const mine = store.get(code);
    if (!mine) return goHome();
    let st;
    try {
      st = await api("room_state", { p_code: code, p_token: mine.token });
    } catch (err) {
      if (code !== current.code) return;
      if (err.code === "NOT_MEMBER") {
        store.remove(code);
        toast("Bu odadaki kaydın bulunamadı (lider seni çıkarmış olabilir).");
        return openRoom(code);
      }
      if (first) {
        toast(err.message);
        goHome();
      } else {
        schedulePoll();
      }
      return;
    }
    if (code !== current.code) return;
    store.set(code, { name: st.me });
    lastRoom = st;
    if (st.status === "drawn") return showResult(st);
    renderRoom(st, first);
    schedulePoll();
  }

  function schedulePoll() {
    stopPolling();
    pollTimer = setTimeout(() => {
      if (document.hidden) return schedulePoll();
      refreshRoom(false);
    }, POLL_MS);
  }
  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && current.screen === "room") refreshRoom(false);
  });

  function renderRoom(st, first) {
    const screen = $("#screen-room");
    if (first || current.screen !== "room") {
      show("room");
      settingsDirty = false;
    }
    bind(screen, {
      code: st.code,
      me: st.me,
      budget: st.budget,
      gift_date: st.gift_date,
      count: String(st.participants.length),
      link: roomLink(st.code),
    });
    $$("[data-show=leader]", screen).forEach((el) => (el.hidden = !st.is_leader));
    $$("[data-show=member]", screen).forEach((el) => (el.hidden = st.is_leader));

    const shareText =
      `🎄 Yılbaşı çekilişine katıl! 🎁\nOda kodu: ${st.code}` +
      (st.budget ? `\nBütçe: ${st.budget}` : "") +
      (st.gift_date ? `\nTarih: ${formatDate(st.gift_date)}` : "") +
      `\n${roomLink(st.code)}`;
    $("#waShare").href = "https://wa.me/?text=" + encodeURIComponent(shareText);
    $("#copyLink").dataset.text = shareText;

    // Katılımcı listesi
    const ul = $("#people");
    const frag = document.createDocumentFragment();
    st.participants.forEach((name, i) => {
      const li = document.createElement("li");
      const icon = document.createElement("span");
      icon.textContent = ["🎅", "🤶", "⛄", "🦌", "🧝", "🎄", "⭐", "❄️"][i % 8];
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = name;
      li.append(icon, who);
      if (name === st.me) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = i === 0 ? "sen · lider" : "sen";
        li.appendChild(tag);
      } else if (i === 0) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "lider";
        li.appendChild(tag);
      }
      if (st.is_leader && name !== st.me) {
        const rm = document.createElement("button");
        rm.className = "remove";
        rm.type = "button";
        rm.title = name + " kişisini çıkar";
        rm.setAttribute("aria-label", name + " kişisini çıkar");
        rm.textContent = "✕";
        rm.addEventListener("click", () => removePerson(name));
        li.appendChild(rm);
      }
      frag.appendChild(li);
    });
    ul.replaceChildren(frag);

    if (st.is_leader) {
      const form = $("#settingsForm");
      if (!settingsDirty) {
        form.budget.value = st.budget || "";
        form.gift_date.value = st.gift_date || "";
      }
      const n = st.participants.length;
      const btn = $("#startBtn");
      btn.disabled = n < 3;
      $("#startHint").textContent =
        n < 3 ? `Çekiliş için en az 3 kişi gerekli (şu an ${n}).` : `${n} kişi hazır! Herkes katıldıysa başlatabilirsin.`;
    }
  }

  $("#copyLink").addEventListener("click", async (e) => {
    const text = e.currentTarget.dataset.text || roomLink(current.code);
    try {
      if (navigator.share && matchMedia("(pointer:coarse)").matches) {
        await navigator.share({ title: "Yılbaşı Çekilişi", text });
        return;
      }
      await navigator.clipboard.writeText(text);
      toast("Davet kopyalandı 📋");
    } catch (err) {
      if (err && err.name === "AbortError") return;
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); toast("Davet kopyalandı 📋"); } catch (e2) { toast("Kopyalanamadı"); }
      ta.remove();
    }
  });

  async function removePerson(name) {
    if (!confirm(`${name} odadan çıkarılsın mı?`)) return;
    const mine = store.get(current.code);
    try {
      await api("remove_participant", { p_code: current.code, p_token: mine.token, p_name: name });
      toast(`${name} çıkarıldı`);
      refreshRoom(false);
    } catch (err) {
      toast(err.message);
    }
  }

  const settingsForm = $("#settingsForm");
  settingsForm.addEventListener("input", () => (settingsDirty = true));
  settingsForm.addEventListener("submit", (e) => {
    e.preventDefault();
    setError(settingsForm);
    const mine = store.get(current.code);
    withBusy($("button[type=submit]", settingsForm), async () => {
      try {
        await api("update_room", {
          p_code: current.code,
          p_token: mine.token,
          p_budget: settingsForm.budget.value.trim() || null,
          p_gift_date: settingsForm.gift_date.value || null,
        });
        settingsDirty = false;
        toast("Kaydedildi ✅");
        refreshRoom(false);
      } catch (err) {
        setError(settingsForm, err.message);
      }
    });
  });

  // ------------------------------------------------------------------
  //  Çekilişi başlat (onay penceresi ile)
  // ------------------------------------------------------------------
  const modal = $("#confirmModal");
  $("#startBtn").addEventListener("click", () => {
    const n = lastRoom ? lastRoom.participants.length : 0;
    $("#confirmText").textContent = `${n} kişi arasında çekiliş yapılacak. Herkes katıldı mı?`;
    modal.hidden = false;
    $("#confirmYes").focus();
  });
  function closeModal() { modal.hidden = true; }
  $("#confirmNo").addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) closeModal(); });
  $("#confirmYes").addEventListener("click", (e) => {
    const mine = store.get(current.code);
    withBusy(e.currentTarget, async () => {
      try {
        await api("start_draw", { p_code: current.code, p_token: mine.token });
        closeModal();
        refreshRoom(false);
      } catch (err) {
        closeModal();
        toast(err.message);
        refreshRoom(false);
      }
    });
  });

  // ------------------------------------------------------------------
  //  Sonuç: sadece KENDİ eşleşmemizi sunucudan isteriz
  // ------------------------------------------------------------------
  async function showResult(st) {
    const mine = store.get(st.code);
    let res;
    try {
      res = await api("my_assignment", { p_code: st.code, p_token: mine.token });
    } catch (err) {
      toast(err.message);
      return goHome();
    }
    if (st.code !== current.code) return;
    const screen = $("#screen-result");
    bind(screen, { me: st.me, budget: st.budget, gift_date: st.gift_date });
    $("#receiverName").textContent = res.receiver;
    $("#gift").classList.remove("open");
    $("#revealBtn").hidden = false;
    $("#resultAfter").hidden = true;
    show("result");
  }

  function reveal() {
    const gift = $("#gift");
    if (gift.classList.contains("open")) return;
    gift.classList.add("open");
    $("#revealBtn").hidden = true;
    if (navigator.vibrate) navigator.vibrate([30, 40, 60]);
    setTimeout(() => {
      $("#resultAfter").hidden = false;
      confetti();
    }, 600);
  }
  $("#revealBtn").addEventListener("click", reveal);
  $("#gift").addEventListener("click", reveal);
  $("#gift").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); reveal(); }
  });

  // ------------------------------------------------------------------
  //  Kar yağışı
  // ------------------------------------------------------------------
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  (function snow() {
    const cv = $("#snow");
    const ctx = cv.getContext("2d");
    let W, H, dpr, flakes = [];
    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(Math.min(110, (W * H) / 9000));
      flakes = Array.from({ length: count }, () => newFlake(true));
    }
    function newFlake(anywhere) {
      const big = Math.random() < 0.12;
      return {
        x: Math.random() * W,
        y: anywhere ? Math.random() * H : -20,
        r: big ? 7 + Math.random() * 5 : 1 + Math.random() * 2.6,
        big,
        vy: big ? 0.35 + Math.random() * 0.35 : 0.3 + Math.random() * 0.8,
        sway: Math.random() * Math.PI * 2,
        swaySpeed: 0.004 + Math.random() * 0.01,
        rot: Math.random() * Math.PI,
        alpha: 0.4 + Math.random() * 0.5,
      };
    }
    function drawFlake(f) {
      ctx.globalAlpha = f.alpha;
      if (!f.big) {
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.rot);
      ctx.lineWidth = 1.4;
      for (let i = 0; i < 6; i++) {
        ctx.rotate(Math.PI / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0); ctx.lineTo(0, -f.r);
        ctx.moveTo(0, -f.r * 0.55); ctx.lineTo(f.r * 0.28, -f.r * 0.8);
        ctx.moveTo(0, -f.r * 0.55); ctx.lineTo(-f.r * 0.28, -f.r * 0.8);
        ctx.stroke();
      }
      ctx.restore();
    }
    function frame() {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "#fff";
      for (const f of flakes) {
        f.sway += f.swaySpeed;
        f.y += f.vy;
        f.x += Math.sin(f.sway) * 0.4;
        f.rot += 0.003;
        if (f.y > H + 20) Object.assign(f, newFlake(false));
        drawFlake(f);
      }
      ctx.globalAlpha = 1;
      if (!reduceMotion) requestAnimationFrame(frame);
    }
    window.addEventListener("resize", resize);
    resize();
    frame();
  })();

  // ------------------------------------------------------------------
  //  Konfeti
  // ------------------------------------------------------------------
  function confetti() {
    if (reduceMotion) return;
    const cv = $("#confetti");
    const ctx = cv.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = ["#d62839", "#f4c542", "#ffffff", "#2bb361", "#ff7b89", "#ffe08a"];
    const parts = Array.from({ length: 170 }, (_, i) => {
      const fromLeft = i % 2 === 0;
      const angle = (fromLeft ? -60 : -120) * (Math.PI / 180) + (Math.random() - 0.5) * 0.9;
      const speed = 9 + Math.random() * 9;
      return {
        x: fromLeft ? 0 : W,
        y: H * 0.65,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        w: 6 + Math.random() * 6,
        h: 8 + Math.random() * 8,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.35,
        color: colors[(Math.random() * colors.length) | 0],
        star: Math.random() < 0.15,
      };
    });
    const start = performance.now();
    function frame(t) {
      const elapsed = t - start;
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.vy += 0.28;
        p.vx *= 0.99;
        p.vy *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, 1 - elapsed / 4500);
        if (p.star) {
          ctx.font = "16px serif";
          ctx.fillText("⭐", -8, 8);
        } else {
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 2)));
        }
        ctx.restore();
      }
      if (elapsed < 4500) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, W, H);
    }
    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------
  //  Başlangıç
  // ------------------------------------------------------------------
  if (!API_URL || API_URL.includes("PROJE-KIMLIGINIZ") || !API_KEY || API_KEY.includes("ANAHTARINIZ")) {
    document.getElementById("app").insertAdjacentHTML(
      "afterbegin",
      '<div class="card" style="border-color:#f4c542"><strong>⚠️ Kurulum eksik:</strong> <code>config.js</code> içine Supabase adresini ve anon anahtarını yazın (README.md\'ye bakın).</div>'
    );
  }

  const params = new URLSearchParams(location.search);
  const codeParam = (params.get("oda") || params.get("code") || "").replace(/\D/g, "");
  if (codeParam) openRoom(codeParam);
  else goHome();
})();
