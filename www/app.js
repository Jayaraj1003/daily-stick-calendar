(() => {
  "use strict";

  const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  const MONTH_SHORT = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  ];
  const WEEKDAYS_SUN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const WEEKDAYS_MON = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const WEEKDAYS_SHORT_SUN = ["S", "M", "T", "W", "T", "F", "S"];
  const WEEKDAYS_SHORT_MON = ["M", "T", "W", "T", "F", "S", "S"];

  const STORAGE_KEY_SETTINGS = "daystick.settings.v1";
  const STORAGE_KEY_DATA_PREFIX = "daystick.year.v1.";

  const todayDate = new Date();
  const todayISO = toISODate(todayDate);

  const defaultSettings = {
    currency: "₹",
    unit: 1,
    startMonth: 0, // 0 = January -> Feb starts at Day 32
    weekStart: 0,  // 0 = Sunday, 1 = Monday
    theme: "light",
    stickerColor: "emerald",
  };

  const state = {
    year: todayDate.getFullYear(),
    view: "year", // "year" | "month" | "board" | "log"
    focusedMonth: 1, // Default Month 2 (February) when switching to Month view to showcase 32, 33...
    filter: "all",   // "all" | "unstuck" | "stuck"
    clickMode: "stick", // "stick" | "details"
    stickDate: todayISO,
    searchAmount: "",
    matchedDays: new Set(),
    logQuery: "",
    settings: loadSettings(),
    stuckMap: {}, // { [dayNum]: { stuckOn: "YYYY-MM-DD", note: "", ts: number } }
    undoStack: [],
    lastStuckDays: new Set(),
    activeModalDay: null,
  };

  // Load year data
  state.stuckMap = loadYearData(state.year);

  // ---------- Helpers ----------

  function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  }

  function daysInMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
  }

  function toISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatReadableDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "—";
    const [y, m, d] = iso.split("-").map(Number);
    return `${MONTH_SHORT[m - 1]} ${d}, ${y}`;
  }

  function formatMoney(amount, withSymbol = true) {
    const formatted = Number(amount).toLocaleString("en-IN");
    if (!withSymbol || !state.settings.currency) return formatted;
    return `${state.settings.currency}${formatted}`;
  }

  function cumulativeUnits(n) {
    return (n * (n + 1)) / 2;
  }

  function getDeterministicTilt(dayNum) {
    const angles = [-2.2, -1.4, -0.8, 0.7, 1.3, 2.0, -1.1, 1.6];
    return `${angles[dayNum % angles.length]}deg`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ---------- Haptics & PWA State ----------

  let deferredInstallPrompt = null;

  function triggerHaptic(pattern = 12) {
    try {
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(pattern);
      }
    } catch {
      // Ignore if unsupported
    }
  }

  function isStandaloneMode() {
    return window.matchMedia?.("(display-mode: standalone)").matches ||
      window.navigator.standalone === true ||
      Boolean(window.Capacitor?.isNativePlatform?.());
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  }

  function updateInstallUI() {
    const topInstallBtn = document.getElementById("install-app-btn");
    const settingsInstallBtn = document.getElementById("settings-install-btn");
    const statusText = document.getElementById("pwa-status-text");
    const installed = isStandaloneMode();

    if (topInstallBtn) {
      topInstallBtn.classList.toggle("hidden", installed || !deferredInstallPrompt);
    }
    if (settingsInstallBtn && statusText) {
      if (installed) {
        settingsInstallBtn.classList.add("hidden");
        statusText.textContent = "Installed as an app · Offline ready";
      } else if (deferredInstallPrompt) {
        settingsInstallBtn.classList.remove("hidden");
        settingsInstallBtn.textContent = "Install App";
        statusText.textContent = "Ready to install on this device";
      } else if (isIOS()) {
        settingsInstallBtn.classList.remove("hidden");
        settingsInstallBtn.textContent = "How to Install";
        statusText.textContent = "Safari: Share → Add to Home Screen";
      } else {
        settingsInstallBtn.classList.remove("hidden");
        settingsInstallBtn.textContent = "Install Guide";
        statusText.textContent = "Works offline once installed on Android, iOS & Desktop";
      }
    }
  }

  async function promptInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice?.outcome === "accepted") {
        showToast("Installing DayStick…", false);
      }
      deferredInstallPrompt = null;
      updateInstallUI();
      return;
    }
    if (isIOS()) {
      showToast("Tap Share → Add to Home Screen to install", false);
      return;
    }
    showToast("Open browser menu (⋮) → Install app / Add to Home screen", false);
  }

  function registerServiceWorker() {
    if (window.Capacitor?.isNativePlatform?.()) return;
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Non-fatal in restricted contexts
      });
    }
  }

  // ---------- Calendar Model ----------

  /**
   * Generates the ordered 12 months and continuous day numbering 1..365/366.
   * When startMonth === 0 (default):
   *   Month 1 = Jan (1..31)
   *   Month 2 = Feb (32..59, or 32..60 in leap year)
   *   ...
   *   Month 12 = Dec (335..365, or 336..366 in leap year)
   */
  function buildCalendarModel(year, startMonth = state.settings.startMonth) {
    const months = [];
    const daysByNum = new Map();
    let counter = 1;

    for (let offset = 0; offset < 12; offset++) {
      const calMonth = (startMonth + offset) % 12;
      const calYear = startMonth + offset >= 12 ? year + 1 : year;
      const numDays = daysInMonth(calYear, calMonth);
      const startDay = counter;
      const days = [];

      for (let dom = 1; dom <= numDays; dom++) {
        const dayNum = counter++;
        const dateObj = new Date(calYear, calMonth, dom);
        const iso = toISODate(dateObj);
        const amount = dayNum * state.settings.unit;
        const entry = {
          dayNum,
          monthOrder: offset + 1,
          monthIndex: calMonth,
          year: calYear,
          dom,
          weekday: dateObj.getDay(),
          iso,
          shortLabel: `${MONTH_SHORT[calMonth]} ${dom}`,
          fullLabel: `${WEEKDAYS_SUN[dateObj.getDay()]}, ${MONTH_NAMES[calMonth]} ${dom}, ${calYear}`,
          amount,
          cumulativeAmount: cumulativeUnits(dayNum) * state.settings.unit,
          isToday: iso === todayISO,
        };
        days.push(entry);
        daysByNum.set(dayNum, entry);
      }

      months.push({
        order: offset + 1,
        monthIndex: calMonth,
        year: calYear,
        name: MONTH_NAMES[calMonth],
        shortName: MONTH_SHORT[calMonth],
        startDay,
        endDay: counter - 1,
        numDays,
        days,
        totalAmount: days.reduce((acc, d) => acc + d.amount, 0),
        firstWeekday: days[0].weekday,
      });
    }

    const totalDays = counter - 1;
    const totalGoal = cumulativeUnits(totalDays) * state.settings.unit;

    return { months, daysByNum, totalDays, totalGoal };
  }

  // ---------- Storage ----------

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (!raw) return { ...defaultSettings };
      const parsed = JSON.parse(raw);
      return {
        ...defaultSettings,
        ...parsed,
        unit: Math.max(1, Math.floor(Number(parsed.unit) || 1)),
        startMonth: Math.min(11, Math.max(0, Math.floor(Number(parsed.startMonth) || 0))),
        weekStart: parsed.weekStart === 1 ? 1 : 0,
      };
    } catch {
      return { ...defaultSettings };
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(state.settings));
  }

  function loadYearData(year) {
    try {
      const raw = localStorage.getItem(`${STORAGE_KEY_DATA_PREFIX}${year}`);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveYearData() {
    localStorage.setItem(`${STORAGE_KEY_DATA_PREFIX}${state.year}`, JSON.stringify(state.stuckMap));
  }

  // ---------- Exact Amount Matcher ----------

  function computeExactMatches(rawAmount, model) {
    const unit = state.settings.unit;
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) return null;

    if (!Number.isInteger(amount)) {
      return { invalidReason: `Enter a whole number amount (step unit is ${formatMoney(unit)}).` };
    }

    if (amount % unit !== 0) {
      const lower = Math.floor(amount / unit) * unit;
      const upper = lower + unit;
      return {
        invalidReason: `${formatMoney(amount)} is not divisible by your step unit (${formatMoney(unit)}). Closest matchable amounts: ${lower > 0 ? formatMoney(lower) + " or " : ""}${formatMoney(upper)}.`,
      };
    }

    const targetUnits = amount / unit;
    const unstuck = [];
    for (let d = 1; d <= model.totalDays; d++) {
      if (!state.stuckMap[d]) unstuck.push(d);
    }
    const unstuckSet = new Set(unstuck);
    const remainingUnits = unstuck.reduce((a, b) => a + b, 0);

    const exactDay = targetUnits >= 1 && targetUnits <= model.totalDays
      ? model.daysByNum.get(targetUnits)
      : null;

    const exactAvailable = Boolean(exactDay && unstuckSet.has(exactDay.dayNum));
    const exactAlreadyStuck = Boolean(exactDay && !unstuckSet.has(exactDay.dayNum));

    const combos = [];
    const seenKeys = new Set();

    const addCombo = (label, days) => {
      if (!days || days.length < 2) return;
      const sorted = [...days].sort((a, b) => a - b);
      const key = sorted.join(",");
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      combos.push({ label, days: sorted });
    };

    if (targetUnits <= remainingUnits) {
      // 1. Consecutive unstuck run: k*a + k*(k-1)/2 = targetUnits
      for (let k = 2; k <= 12; k++) {
        const numer = targetUnits - (k * (k - 1)) / 2;
        if (numer <= 0) break;
        if (numer % k === 0) {
          const a = numer / k;
          if (a >= 1 && a + k - 1 <= model.totalDays) {
            let allFree = true;
            const run = [];
            for (let i = 0; i < k; i++) {
              const d = a + i;
              if (!unstuckSet.has(d)) {
                allFree = false;
                break;
              }
              run.push(d);
            }
            if (allFree) {
              addCombo(`${k} consecutive days`, run);
              break;
            }
          }
        }
      }

      // 2. Balanced 2-sticker pairs
      let pairCount = 0;
      const mid = Math.floor(targetUnits / 2);
      for (let low = mid; low >= 1 && pairCount < 2; low--) {
        const high = targetUnits - low;
        if (high === low || high > model.totalDays) continue;
        if (unstuckSet.has(low) && unstuckSet.has(high)) {
          addCombo("2-sticker pair", [low, high]);
          pairCount++;
        }
      }

      // 3. One largest-possible 2-sticker pair (uses high numbers)
      if (pairCount === 0 || targetUnits > 60) {
        for (let high = Math.min(model.totalDays, targetUnits - 1); high > targetUnits / 2; high--) {
          const low = targetUnits - high;
          if (low >= 1 && low !== high && unstuckSet.has(low) && unstuckSet.has(high)) {
            addCombo("Big + small pair", [low, high]);
            break;
          }
        }
      }

      // 4. Quick 3-sticker combo (around target/3)
      if (combos.length < 4 && unstuck.length >= 3) {
        const third = Math.floor(targetUnits / 3);
        let found3 = null;
        for (let i = 0; i < unstuck.length && !found3; i++) {
          const a = unstuck[i];
          if (a >= third + 15 && targetUnits > 60) continue;
          const rem = targetUnits - a;
          let l = i + 1;
          let r = unstuck.length - 1;
          while (l < r) {
            const sum = unstuck[l] + unstuck[r];
            if (sum === rem) {
              found3 = [a, unstuck[l], unstuck[r]];
              break;
            } else if (sum < rem) {
              l++;
            } else {
              r--;
            }
          }
        }
        if (found3) addCombo("3-sticker combo", found3);
      }

      // 5. Greedy max-first combo (handles large sums like ₹2000!)
      if (combos.length < 4 && (targetUnits > model.totalDays || combos.length === 0)) {
        let rem = targetUnits;
        const picked = [];
        for (let i = unstuck.length - 1; i >= 0 && rem > 0; i--) {
          const d = unstuck[i];
          if (d <= rem) {
            picked.push(d);
            rem -= d;
          }
          if (picked.length > 25) break;
        }
        if (rem === 0 && picked.length >= 2) {
          addCombo(`Best ${picked.length}-sticker fit`, picked);
        }
      }
    }

    return {
      amount,
      targetUnits,
      exactDay,
      exactAvailable,
      exactAlreadyStuck,
      combos: combos.slice(0, 4),
      exceedsRemaining: targetUnits > remainingUnits,
      remainingAmount: remainingUnits * unit,
    };
  }

  // ---------- Mutations + Undo ----------

  function applyStickBatch(dayNums, options = {}) {
    const model = buildCalendarModel(state.year);
    const stuckOn = options.stuckOn || state.stickDate || todayISO;
    const note = options.note !== undefined ? options.note : undefined;

    const prevSnapshot = {};
    const changed = [];
    const prevStats = computeStats(model);

    for (const d of dayNums) {
      if (d < 1 || d > model.totalDays) continue;
      prevSnapshot[d] = state.stuckMap[d] ? { ...state.stuckMap[d] } : null;
      state.stuckMap[d] = {
        stuckOn,
        note: note !== undefined ? note : (state.stuckMap[d]?.note || ""),
        ts: Date.now(),
      };
      changed.push(d);
    }

    if (!changed.length) return;

    state.undoStack.push({ type: "batch", snapshot: prevSnapshot });
    if (state.undoStack.length > 40) state.undoStack.shift();

    state.lastStuckDays = new Set(changed);
    setTimeout(() => {
      state.lastStuckDays.clear();
    }, 600);

    saveYearData();
    const newStats = computeStats(model);

    // Check milestones or completed month for celebratory confetti
    const crossedMilestone = [25, 50, 75, 100].some(
      (m) => prevStats.percent < m && newStats.percent >= m
    );
    const completedMonth = model.months.find((mo) =>
      changed.some((d) => d >= mo.startDay && d <= mo.endDay) &&
      mo.days.every((day) => Boolean(state.stuckMap[day.dayNum])) &&
      !prevStats.completedMonthOrders.has(mo.order)
    );

    if (crossedMilestone || completedMonth) {
      triggerHaptic([16, 40, 22]);
      fireConfetti();
    } else {
      triggerHaptic(12);
    }

    const totalAmt = changed.reduce((sum, d) => sum + d * state.settings.unit, 0);
    const label = changed.length === 1
      ? `Stuck #${changed[0]} (${formatMoney(totalAmt)})`
      : `Stuck ${changed.length} stickers (${formatMoney(totalAmt)})`;

    const extra = completedMonth ? ` · ${completedMonth.name} complete!` : "";
    showToast(`${label}${extra}`, true);
    renderAll();
  }

  function applyUnstick(dayNum) {
    if (!state.stuckMap[dayNum]) return;
    const prevSnapshot = { [dayNum]: { ...state.stuckMap[dayNum] } };
    delete state.stuckMap[dayNum];
    state.undoStack.push({ type: "batch", snapshot: prevSnapshot });
    saveYearData();
    triggerHaptic(8);
    showToast(`Unstuck #${dayNum}`, true);
    renderAll();
  }

  function undoLastAction() {
    const last = state.undoStack.pop();
    if (!last) {
      showToast("Nothing to undo", false);
      return;
    }
    for (const [dayKey, prevVal] of Object.entries(last.snapshot)) {
      if (prevVal === null) {
        delete state.stuckMap[dayKey];
      } else {
        state.stuckMap[dayKey] = prevVal;
      }
    }
    saveYearData();
    showToast("Undid last change", false);
    renderAll();
  }

  function computeStats(model) {
    let stuckCount = 0;
    let stuckAmount = 0;
    let nextUnstuck = null;
    const completedMonthOrders = new Set();

    for (let d = 1; d <= model.totalDays; d++) {
      if (state.stuckMap[d]) {
        stuckCount++;
        stuckAmount += d * state.settings.unit;
      } else if (nextUnstuck === null) {
        nextUnstuck = model.daysByNum.get(d);
      }
    }

    for (const mo of model.months) {
      if (mo.days.every((day) => Boolean(state.stuckMap[day.dayNum]))) {
        completedMonthOrders.add(mo.order);
      }
    }

    const percent = model.totalGoal > 0 ? (stuckAmount / model.totalGoal) * 100 : 0;
    const remainingAmount = model.totalGoal - stuckAmount;
    const remainingCount = model.totalDays - stuckCount;

    return {
      stuckCount,
      stuckAmount,
      remainingAmount,
      remainingCount,
      percent,
      nextUnstuck,
      completedMonthOrders,
    };
  }

  // ---------- Toast ----------

  let toastTimer = null;
  function showToast(message, showUndo = false) {
    const region = document.getElementById("toast-region");
    region.innerHTML = "";
    const toast = document.createElement("div");
    toast.className = "toast";
    const span = document.createElement("span");
    span.textContent = message;
    toast.appendChild(span);

    if (showUndo && state.undoStack.length > 0) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-undo-btn";
      btn.textContent = "Undo";
      btn.addEventListener("click", () => {
        undoLastAction();
        region.innerHTML = "";
      });
      toast.appendChild(btn);
    }

    region.appendChild(toast);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      region.innerHTML = "";
    }, 3600);
  }

  // ---------- Confetti ----------

  function fireConfetti() {
    const canvas = document.getElementById("confetti-canvas");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.scale(dpr, dpr);

    const colors = ["#0f766e", "#14b8a6", "#f59e0b", "#f97316", "#6366f1", "#10b981"];
    const pieces = Array.from({ length: 70 }, () => ({
      x: window.innerWidth * (0.25 + Math.random() * 0.5),
      y: window.innerHeight * 0.28,
      vx: (Math.random() - 0.5) * 11,
      vy: -5 - Math.random() * 8,
      size: 6 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.3,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 1,
    }));

    function frame() {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      let alive = false;
      for (const p of pieces) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.rot += p.vrot;
        p.life -= 0.014;
        if (p.life > 0 && p.y < window.innerHeight + 30) {
          alive = true;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
          ctx.restore();
        }
      }
      if (alive) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      }
    }
    requestAnimationFrame(frame);
  }

  // ---------- Rendering ----------

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.settings.theme);
    document.documentElement.setAttribute("data-sticker", state.settings.stickerColor);
    const metaTheme = document.getElementById("meta-theme-color");
    if (metaTheme) {
      const colorMap = {
        emerald: "#0f766e",
        terracotta: "#c2410c",
        indigo: "#4338ca",
        amber: "#b45309",
      };
      metaTheme.setAttribute(
        "content",
        state.settings.theme === "dark" ? "#13110e" : (colorMap[state.settings.stickerColor] || "#0f766e")
      );
    }
    const themeBtn = document.getElementById("theme-toggle-btn");
    if (themeBtn) {
      themeBtn.textContent = state.settings.theme === "dark" ? "Light Mode" : "Dark Mode";
    }
    document.querySelectorAll("#sticker-swatches .swatch-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.sticker === state.settings.stickerColor);
    });
  }

  function renderAll() {
    applyTheme();
    const model = buildCalendarModel(state.year);
    const stats = computeStats(model);

    // Header
    document.getElementById("current-year-label").textContent = String(state.year);
    const leap = model.totalDays === 366;
    document.getElementById("year-days-badge").textContent = leap
      ? `${model.totalDays} days · Leap`
      : `${model.totalDays} days`;

    // Print Header
    document.getElementById("print-title").textContent =
      `DayStick ${state.year} — Continuous Sticker Calendar (1 to ${model.totalDays})`;
    document.getElementById("print-subtitle").textContent =
      `Month 2 starts at Day ${model.months[1].startDay}. Total goal: ${formatMoney(model.totalGoal)}.`;

    // Tabs (desktop + mobile bottom nav)
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".bottom-nav-btn").forEach((btn) => {
      const active = btn.dataset.view === state.view;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-current", active ? "page" : "false");
    });
    const fabSym = document.getElementById("mobile-fab-symbol");
    if (fabSym) {
      fabSym.textContent = state.settings.currency || "#";
    }

    // Summary Stats
    document.getElementById("stat-total-stuck").textContent = formatMoney(stats.stuckAmount);
    document.getElementById("stat-goal-ratio").textContent = `of ${formatMoney(model.totalGoal)} goal`;
    document.getElementById("stat-days-done").innerHTML = `${stats.stuckCount} <small>/ ${model.totalDays}</small>`;
    document.getElementById("stat-percent").textContent = `${stats.percent.toFixed(1)}% completed`;
    document.getElementById("stat-remaining").textContent = formatMoney(stats.remainingAmount);
    document.getElementById("stat-days-left").textContent = `${stats.remainingCount} stickers left`;

    const quickNextBtn = document.getElementById("quick-stick-next-btn");
    const nextDateEl = document.getElementById("stat-next-date");
    if (stats.nextUnstuck) {
      quickNextBtn.disabled = false;
      quickNextBtn.textContent = `Stick #${stats.nextUnstuck.dayNum} · ${formatMoney(stats.nextUnstuck.amount)}`;
      quickNextBtn.dataset.day = String(stats.nextUnstuck.dayNum);
      nextDateEl.textContent = stats.nextUnstuck.shortLabel;
    } else {
      quickNextBtn.disabled = true;
      quickNextBtn.textContent = "All stuck! 🎉";
      delete quickNextBtn.dataset.day;
      nextDateEl.textContent = `${model.totalDays} of ${model.totalDays} complete`;
    }

    const fill = document.getElementById("progress-fill");
    fill.style.width = `${Math.min(100, stats.percent).toFixed(2)}%`;
    document.getElementById("progress-track").setAttribute("aria-valuenow", String(Math.round(stats.percent)));

    const completedMoCount = stats.completedMonthOrders.size;
    document.getElementById("streak-meta").textContent = completedMoCount > 0
      ? `${completedMoCount} / 12 months complete`
      : (stats.stuckCount > 0 ? `Keep sticking any exact amount!` : `Start sticking from any date!`);

    // Matcher UI
    document.getElementById("matcher-currency-prefix").textContent = state.settings.currency || "#";
    document.getElementById("stick-date-input").value = state.stickDate;
    renderQuickAmounts(model);
    renderMatcherResults(model);

    // Toolbar visibility
    const monthNav = document.getElementById("month-nav-controls");
    monthNav.classList.toggle("hidden", state.view !== "month");
    const filterPills = document.getElementById("status-filter-pills");
    filterPills.classList.toggle("hidden", state.view === "log");

    if (state.view === "month") {
      const mo = model.months[state.focusedMonth] || model.months[0];
      document.getElementById("focused-month-name").textContent = `${mo.name} ${mo.year}`;
      document.getElementById("focused-month-range").textContent =
        `Days ${mo.startDay} – ${mo.endDay} · ${mo.numDays} stickers`;
    }

    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.mode === state.clickMode);
    });
    document.getElementById("toolbar-hint").textContent =
      state.clickMode === "stick"
        ? "Click any day to stick · Right-click for details"
        : "Click any day to edit stuck date & note";

    // Main View
    const container = document.getElementById("view-container");
    if (state.view === "year") {
      renderYearView(container, model);
    } else if (state.view === "month") {
      renderMonthView(container, model);
    } else if (state.view === "board") {
      renderBoardView(container, model);
    } else {
      renderLogView(container, model);
    }
  }

  function renderQuickAmounts(model) {
    const row = document.getElementById("quick-amounts-row");
    const u = state.settings.unit;
    const candidates = [1, 10, 32, 50, 100, 150, 200, 365]
      .filter((d) => d <= model.totalDays)
      .slice(0, 8);

    row.innerHTML = `<span class="quick-amt-label">Try:</span>` + candidates.map((d) => {
      const amt = d * u;
      const isStuck = Boolean(state.stuckMap[d]);
      return `<button type="button" class="quick-amt-chip" data-amt="${amt}" title="Day #${d} (${isStuck ? "already stuck — finds combos" : "available"})">${formatMoney(amt)}</button>`;
    }).join("");

    row.querySelectorAll(".quick-amt-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById("exact-amount-input");
        input.value = btn.dataset.amt;
        state.searchAmount = btn.dataset.amt;
        document.getElementById("clear-amount-btn").classList.remove("hidden");
        renderAll();
      });
    });
  }

  function renderMatcherResults(model) {
    const box = document.getElementById("matcher-results");
    const clearBtn = document.getElementById("clear-amount-btn");
    const trimmed = state.searchAmount.trim();
    state.matchedDays.clear();

    if (!trimmed) {
      box.classList.add("hidden");
      box.innerHTML = "";
      clearBtn.classList.add("hidden");
      return;
    }

    clearBtn.classList.remove("hidden");
    const res = computeExactMatches(trimmed, model);
    if (!res) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    box.classList.remove("hidden");

    if (res.invalidReason) {
      box.innerHTML = `
        <div class="match-banner is-warn">
          <div class="match-banner-main">
            <div class="match-sticker-dot">!</div>
            <div class="match-text">
              <strong>No exact unit match</strong>
              <span>${escapeHtml(res.invalidReason)}</span>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const parts = [];

    if (res.exactAvailable && res.exactDay) {
      state.matchedDays.add(res.exactDay.dayNum);
      parts.push(`
        <div class="match-banner">
          <div class="match-banner-main">
            <div class="match-sticker-dot">#${res.exactDay.dayNum}</div>
            <div class="match-text">
              <strong>Exact match: Day #${res.exactDay.dayNum} (${escapeHtml(res.exactDay.shortLabel)}) — ${formatMoney(res.exactDay.amount)}</strong>
              <span>Month ${res.exactDay.monthOrder} · ${escapeHtml(res.exactDay.fullLabel)}</span>
            </div>
          </div>
          <div class="match-actions">
            <button type="button" class="ghost-btn" data-jump-month="${res.exactDay.monthOrder - 1}">Show Month</button>
            <button type="button" class="primary-btn" data-stick-exact="${res.exactDay.dayNum}">Stick #${res.exactDay.dayNum}</button>
          </div>
        </div>
      `);
    } else if (res.exactAlreadyStuck && res.exactDay) {
      const rec = state.stuckMap[res.exactDay.dayNum];
      parts.push(`
        <div class="match-banner is-warn">
          <div class="match-banner-main">
            <div class="match-sticker-dot">✓</div>
            <div class="match-text">
              <strong>Day #${res.exactDay.dayNum} (${escapeHtml(res.exactDay.shortLabel)}) is already stuck!</strong>
              <span>Stuck on ${escapeHtml(formatReadableDate(rec.stuckOn))}. Pick a combination below to stick ${formatMoney(res.amount)} using open stickers.</span>
            </div>
          </div>
          <div class="match-actions">
            <button type="button" class="ghost-btn" data-jump-month="${res.exactDay.monthOrder - 1}">View Month</button>
          </div>
        </div>
      `);
    } else if (res.exceedsRemaining) {
      parts.push(`
        <div class="match-banner is-warn">
          <div class="match-banner-main">
            <div class="match-sticker-dot">∞</div>
            <div class="match-text">
              <strong>${formatMoney(res.amount)} exceeds your remaining stickers</strong>
              <span>You have ${formatMoney(res.remainingAmount)} left unstuck for ${state.year}.</span>
            </div>
          </div>
        </div>
      `);
    }

    if (res.combos.length > 0) {
      // Highlight the first combo if exact single day isn't available
      if (!res.exactAvailable) {
        res.combos[0].days.forEach((d) => state.matchedDays.add(d));
      }
      parts.push(`<div class="combo-section-title">${res.exactAvailable ? "Or split across multiple stickers" : "Available exact combinations"}</div>`);
      parts.push(`<div class="combo-grid">${res.combos.map((combo, idx) => {
        const pills = combo.days.map((d) => {
          const entry = model.daysByNum.get(d);
          return `<span class="combo-num-pill">#${d}<small>${escapeHtml(entry.shortLabel)}</small></span>`;
        }).join("");
        return `
          <div class="combo-card">
            <div class="combo-head">
              <span class="combo-tag">${escapeHtml(combo.label)}</span>
              <span class="combo-sum">${formatMoney(res.amount)}</span>
            </div>
            <div class="combo-chips">${pills}</div>
            <div style="display:flex;justify-content:flex-end;gap:6px;">
              <button type="button" class="ghost-btn" data-highlight-combo="${idx}">Highlight</button>
              <button type="button" class="primary-btn" data-stick-combo="${idx}">Stick all</button>
            </div>
          </div>
        `;
      }).join("")}</div>`);
    } else if (!res.exactAvailable && !res.exceedsRemaining) {
      parts.push(`
        <div class="match-banner is-warn">
          <div class="match-banner-main">
            <div class="match-sticker-dot">?</div>
            <div class="match-text">
              <strong>No exact unstuck combo found for ${formatMoney(res.amount)}</strong>
              <span>Try a slightly different amount or switch to Details to check stuck numbers.</span>
            </div>
          </div>
        </div>
      `);
    }

    box.innerHTML = parts.join("");

    const stickExactBtn = box.querySelector("[data-stick-exact]");
    if (stickExactBtn) {
      stickExactBtn.addEventListener("click", () => {
        const d = Number(stickExactBtn.dataset.stickExact);
        state.searchAmount = "";
        document.getElementById("exact-amount-input").value = "";
        applyStickBatch([d], { stuckOn: state.stickDate });
      });
    }

    box.querySelectorAll("[data-jump-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.focusedMonth = Number(btn.dataset.jumpMonth);
        state.view = "month";
        renderAll();
        scrollToMonthCard();
      });
    });

    box.querySelectorAll("[data-stick-combo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const combo = res.combos[Number(btn.dataset.stickCombo)];
        if (combo) {
          state.searchAmount = "";
          document.getElementById("exact-amount-input").value = "";
          applyStickBatch(combo.days, { stuckOn: state.stickDate });
        }
      });
    });

    box.querySelectorAll("[data-highlight-combo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const combo = res.combos[Number(btn.dataset.highlightCombo)];
        if (combo) {
          state.matchedDays = new Set(combo.days);
          document.querySelectorAll(".day-tile").forEach((el) => {
            el.classList.toggle("is-match", state.matchedDays.has(Number(el.dataset.day)));
          });
          showToast(`Highlighted #${combo.days.join(", #")}`, false);
        }
      });
    });
  }

  function createMiniTile(entry) {
    const stuck = state.stuckMap[entry.dayNum];
    const isMatch = state.matchedDays.has(entry.dayNum);
    const isDimmed =
      (state.filter === "stuck" && !stuck) ||
      (state.filter === "unstuck" && stuck);
    const justStuck = state.lastStuckDays.has(entry.dayNum);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.day = String(entry.dayNum);
    btn.className = [
      "day-tile",
      stuck ? "is-stuck" : "",
      entry.isToday ? "is-today" : "",
      isMatch ? "is-match" : "",
      isDimmed ? "is-dimmed" : "",
      justStuck ? "just-stuck" : "",
    ].filter(Boolean).join(" ");
    btn.style.setProperty("--tilt", getDeterministicTilt(entry.dayNum));
    btn.setAttribute("aria-pressed", String(Boolean(stuck)));
    btn.setAttribute(
      "aria-label",
      `Day ${entry.dayNum}, ${entry.fullLabel}, ${formatMoney(entry.amount)}, ${stuck ? "stuck on " + formatReadableDate(stuck.stuckOn) : "unstuck"}`
    );
    btn.title = stuck
      ? `#${entry.dayNum} (${entry.shortLabel}) · ${formatMoney(entry.amount)}\nStuck on ${formatReadableDate(stuck.stuckOn)}${stuck.note ? "\nNote: " + stuck.note : ""}`
      : `#${entry.dayNum} (${entry.shortLabel}) · ${formatMoney(entry.amount)}`;

    btn.innerHTML = `
      <span class="tile-real">${entry.dom}</span>
      ${stuck ? `<span class="tile-check" aria-hidden="true">✓</span>` : ""}
      <span class="tile-num">${entry.dayNum}</span>
      ${state.settings.unit !== 1 ? `<span class="tile-amt">${formatMoney(entry.amount, false)}</span>` : ""}
    `;

    wireTileInteractions(btn, entry.dayNum);
    return btn;
  }

  function wireTileInteractions(el, dayNum) {
    let pressTimer = null;
    let longPressed = false;

    const clearPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    el.addEventListener("touchstart", () => {
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        triggerHaptic(18);
        openDayModal(dayNum);
      }, 480);
    }, { passive: true });
    el.addEventListener("touchend", clearPress, { passive: true });
    el.addEventListener("touchmove", clearPress, { passive: true });
    el.addEventListener("touchcancel", clearPress, { passive: true });

    el.addEventListener("click", (e) => {
      if (longPressed) {
        longPressed = false;
        return;
      }
      if (state.clickMode === "details" || e.shiftKey) {
        openDayModal(dayNum);
        return;
      }
      if (state.stuckMap[dayNum]) {
        applyUnstick(dayNum);
      } else {
        applyStickBatch([dayNum], { stuckOn: state.stickDate });
      }
    });

    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openDayModal(dayNum);
    });
  }

  function renderYearView(container, model) {
    const grid = document.createElement("div");
    grid.className = "year-grid";
    const weekdays = state.settings.weekStart === 1 ? WEEKDAYS_SHORT_MON : WEEKDAYS_SHORT_SUN;

    for (const mo of model.months) {
      const stuckInMo = mo.days.filter((d) => Boolean(state.stuckMap[d.dayNum]));
      const stuckAmt = stuckInMo.reduce((sum, d) => sum + d.amount, 0);
      const pct = mo.numDays > 0 ? (stuckInMo.length / mo.numDays) * 100 : 0;

      const card = document.createElement("article");
      card.className = `month-card${stuckInMo.length === mo.numDays ? " is-complete" : ""}`;

      card.innerHTML = `
        <div class="month-card-head">
          <button type="button" class="month-card-title-btn" data-open-month="${mo.order - 1}" title="Zoom into ${mo.name}">
            <div class="month-card-title-row">
              <strong>${mo.name}</strong>
              <span class="month-num-tag">M${mo.order}</span>
            </div>
            <span class="month-card-range">Days ${mo.startDay} – ${mo.endDay}</span>
          </button>
          <div class="month-card-stats">
            <strong>${stuckInMo.length}/${mo.numDays}</strong>
            <span>${formatMoney(stuckAmt)} / ${formatMoney(mo.totalAmount)}</span>
          </div>
        </div>
        <div class="month-mini-bar"><div style="width:${pct.toFixed(1)}%"></div></div>
        <div class="weekday-row">${weekdays.map((w) => `<span>${w}</span>`).join("")}</div>
      `;

      const daysGrid = document.createElement("div");
      daysGrid.className = "mini-days-grid";

      const leadBlanks = (mo.firstWeekday - state.settings.weekStart + 7) % 7;
      for (let i = 0; i < leadBlanks; i++) {
        const blank = document.createElement("div");
        blank.className = "day-cell-empty";
        daysGrid.appendChild(blank);
      }

      for (const entry of mo.days) {
        daysGrid.appendChild(createMiniTile(entry));
      }

      card.appendChild(daysGrid);
      card.querySelector("[data-open-month]").addEventListener("click", () => {
        state.focusedMonth = mo.order - 1;
        state.view = "month";
        renderAll();
        scrollToMonthCard();
      });

      grid.appendChild(card);
    }

    container.innerHTML = "";
    container.appendChild(grid);
  }

  function renderMonthView(container, model) {
    const mo = model.months[state.focusedMonth] || model.months[0];
    const stuckInMo = mo.days.filter((d) => Boolean(state.stuckMap[d.dayNum]));
    const stuckAmt = stuckInMo.reduce((sum, d) => sum + d.amount, 0);
    const weekdays = state.settings.weekStart === 1 ? WEEKDAYS_MON : WEEKDAYS_SUN;

    const card = document.createElement("article");
    card.className = "month-focus-card";
    card.innerHTML = `
      <div class="month-focus-header">
        <div>
          <h2>${mo.name} ${mo.year} <span class="month-num-tag" style="vertical-align:middle">Month ${mo.order}</span></h2>
          <p>Continuous day stickers <strong>#${mo.startDay}</strong> to <strong>#${mo.endDay}</strong> · Small date shows calendar day (1–${mo.numDays})</p>
        </div>
        <div class="month-focus-summary">
          <div>
            <span>Stuck</span>
            <strong>${stuckInMo.length} / ${mo.numDays}</strong>
          </div>
          <div>
            <span>Amount</span>
            <strong>${formatMoney(stuckAmt)} <small style="color:var(--ink-muted);font-weight:600">/ ${formatMoney(mo.totalAmount)}</small></strong>
          </div>
        </div>
      </div>
      <div class="focus-weekday-row">${weekdays.map((w) => `<span>${w}</span>`).join("")}</div>
    `;

    const grid = document.createElement("div");
    grid.className = "focus-days-grid";

    const leadBlanks = (mo.firstWeekday - state.settings.weekStart + 7) % 7;
    for (let i = 0; i < leadBlanks; i++) {
      const blank = document.createElement("div");
      blank.className = "day-cell-empty";
      grid.appendChild(blank);
    }

    for (const entry of mo.days) {
      const stuck = state.stuckMap[entry.dayNum];
      const isMatch = state.matchedDays.has(entry.dayNum);
      const isDimmed =
        (state.filter === "stuck" && !stuck) ||
        (state.filter === "unstuck" && stuck);
      const justStuck = state.lastStuckDays.has(entry.dayNum);

      const tile = document.createElement("button");
      tile.type = "button";
      tile.dataset.day = String(entry.dayNum);
      tile.className = [
        "day-tile",
        stuck ? "is-stuck" : "",
        entry.isToday ? "is-today" : "",
        isMatch ? "is-match" : "",
        isDimmed ? "is-dimmed" : "",
        justStuck ? "just-stuck" : "",
      ].filter(Boolean).join(" ");
      tile.style.setProperty("--tilt", getDeterministicTilt(entry.dayNum));
      tile.setAttribute("aria-pressed", String(Boolean(stuck)));
      tile.setAttribute(
        "aria-label",
        `Day ${entry.dayNum}, ${entry.fullLabel}, ${formatMoney(entry.amount)}, ${stuck ? "stuck" : "unstuck"}`
      );

      tile.innerHTML = `
        <div class="focus-tile-top">
          <span>${entry.shortLabel}${entry.isToday ? " · Today" : ""}</span>
          <span>${stuck ? "✓" : ""}</span>
        </div>
        <div class="focus-tile-center">
          <span class="focus-tile-num">${entry.dayNum}</span>
        </div>
        <div class="focus-tile-bottom">
          <span class="focus-tile-amt">${formatMoney(entry.amount)}</span>
          ${stuck ? `<span class="focus-tile-stuck-tag">${escapeHtml(stuck.stuckOn.slice(5))}</span>` : ""}
        </div>
      `;

      wireTileInteractions(tile, entry.dayNum);
      grid.appendChild(tile);
    }

    card.appendChild(grid);
    container.innerHTML = "";
    container.appendChild(card);
  }

  function renderBoardView(container, model) {
    const card = document.createElement("div");
    card.className = "board-card";

    for (let start = 1; start <= model.totalDays; start += 50) {
      const end = Math.min(model.totalDays, start + 49);
      let stuckInGroup = 0;
      let groupAmt = 0;

      const section = document.createElement("section");
      const grid = document.createElement("div");
      grid.className = "board-grid";

      for (let d = start; d <= end; d++) {
        const entry = model.daysByNum.get(d);
        if (state.stuckMap[d]) {
          stuckInGroup++;
          groupAmt += entry.amount;
        }
        grid.appendChild(createMiniTile(entry));
      }

      const head = document.createElement("div");
      head.className = "board-group-head";
      head.innerHTML = `
        <strong>Stickers #${start} – #${end}</strong>
        <span>${stuckInGroup} / ${end - start + 1} stuck · ${formatMoney(groupAmt)}</span>
      `;

      section.appendChild(head);
      section.appendChild(grid);
      card.appendChild(section);
    }

    container.innerHTML = "";
    container.appendChild(card);
  }

  function renderLogView(container, model) {
    const entries = Object.entries(state.stuckMap)
      .map(([dStr, rec]) => {
        const dayNum = Number(dStr);
        const day = model.daysByNum.get(dayNum);
        return day ? { ...day, ...rec } : null;
      })
      .filter(Boolean)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0) || b.dayNum - a.dayNum);

    const q = state.logQuery.trim().toLowerCase();
    const filtered = q
      ? entries.filter((e) =>
          String(e.dayNum).includes(q) ||
          e.shortLabel.toLowerCase().includes(q) ||
          e.stuckOn.includes(q) ||
          (e.note || "").toLowerCase().includes(q)
        )
      : entries;

    const card = document.createElement("div");
    card.className = "log-card";
    card.innerHTML = `
      <div class="log-header">
        <div>
          <h2>Sticker Activity Log (${entries.length})</h2>
          <span style="font-size:0.8rem;color:var(--ink-muted)">Every sticker you stuck, its continuous day number, and the real date you logged it.</span>
        </div>
        <input type="search" class="log-search" id="log-search-input" placeholder="Search #, month, date, or note…" value="${escapeHtml(state.logQuery)}" />
      </div>
      <div class="log-table-wrap" id="log-table-slot"></div>
    `;

    const slot = card.querySelector("#log-table-slot");
    if (filtered.length === 0) {
      slot.innerHTML = `
        <div class="empty-state">
          <strong>${entries.length === 0 ? "No stickers stuck yet" : "No matching entries"}</strong>
          <p>${entries.length === 0 ? "Enter an exact amount above or click any day on the calendar to stick your first sticker!" : "Try clearing your search filter."}</p>
        </div>
      `;
    } else {
      slot.innerHTML = `
        <table class="log-table">
          <thead>
            <tr>
              <th>Sticker #</th>
              <th>Calendar Date</th>
              <th>Amount</th>
              <th>Stuck On</th>
              <th>Note</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((e) => `
              <tr>
                <td><span class="log-sticker-pill">#${e.dayNum}</span></td>
                <td>${escapeHtml(e.shortLabel)} <small style="color:var(--ink-muted)">(M${e.monthOrder})</small></td>
                <td><strong>${formatMoney(e.amount)}</strong></td>
                <td>${escapeHtml(formatReadableDate(e.stuckOn))}</td>
                <td style="color:var(--ink-secondary)">${escapeHtml(e.note || "—")}</td>
                <td style="text-align:right;white-space:nowrap;">
                  <button type="button" class="ghost-btn" data-edit-day="${e.dayNum}" style="padding:4px 9px;font-size:0.76rem">Edit</button>
                  <button type="button" class="danger-ghost-btn" data-remove-day="${e.dayNum}" style="padding:4px 9px;font-size:0.76rem">Unstick</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
    }

    card.querySelector("#log-search-input").addEventListener("input", (e) => {
      state.logQuery = e.target.value;
      renderLogView(container, model);
      const next = container.querySelector("#log-search-input");
      if (next) {
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    });

    card.querySelectorAll("[data-edit-day]").forEach((btn) => {
      btn.addEventListener("click", () => openDayModal(Number(btn.dataset.editDay)));
    });
    card.querySelectorAll("[data-remove-day]").forEach((btn) => {
      btn.addEventListener("click", () => applyUnstick(Number(btn.dataset.removeDay)));
    });

    container.innerHTML = "";
    container.appendChild(card);
  }

  // ---------- Modals ----------

  function openDayModal(dayNum) {
    const model = buildCalendarModel(state.year);
    const entry = model.daysByNum.get(dayNum);
    if (!entry) return;
    state.activeModalDay = dayNum;
    const stuck = state.stuckMap[dayNum];

    document.getElementById("day-modal-eyebrow").textContent =
      `Month ${entry.monthOrder} (${MONTH_NAMES[entry.monthIndex]}) · Continuous Day`;
    document.getElementById("day-modal-title").textContent = `Sticker #${entry.dayNum}`;
    document.getElementById("day-modal-num").textContent = String(entry.dayNum);
    document.getElementById("day-modal-real-date").textContent = entry.shortLabel;
    document.getElementById("day-modal-badge").classList.toggle("is-stuck", Boolean(stuck));
    document.getElementById("day-modal-amount").textContent = formatMoney(entry.amount);
    document.getElementById("day-modal-status").textContent = stuck
      ? `Stuck (${formatReadableDate(stuck.stuckOn)})`
      : "Unstuck";
    document.getElementById("day-modal-n").textContent = String(entry.dayNum);
    document.getElementById("day-modal-cum").textContent = formatMoney(entry.cumulativeAmount);

    document.getElementById("day-modal-stuck-date").value = stuck?.stuckOn || state.stickDate || todayISO;
    document.getElementById("day-modal-note").value = stuck?.note || "";
    document.getElementById("day-modal-unstick-btn").classList.toggle("hidden", !stuck);
    document.getElementById("day-modal-save-btn").textContent = stuck
      ? `Save #${entry.dayNum}`
      : `Stick #${entry.dayNum} · ${formatMoney(entry.amount)}`;

    document.getElementById("day-modal-backdrop").classList.remove("hidden");
  }

  function closeDayModal() {
    state.activeModalDay = null;
    document.getElementById("day-modal-backdrop").classList.add("hidden");
  }

  function scrollToFirstUnstuckDay() {
    const model = buildCalendarModel(state.year);
    let firstUnstuck = null;
    for (let d = 1; d <= model.totalDays; d++) {
      if (!state.stuckMap[d]) {
        firstUnstuck = d;
        break;
      }
    }
    requestAnimationFrame(() => {
      if (firstUnstuck !== null) {
        const tile = document.querySelector(`#view-container .day-tile[data-day="${firstUnstuck}"]`);
        if (tile) {
          tile.scrollIntoView({ behavior: "smooth", block: "center" });
          tile.classList.remove("is-focus-flash");
          void tile.offsetWidth;
          tile.classList.add("is-focus-flash");
          setTimeout(() => tile.classList.remove("is-focus-flash"), 1500);
          return;
        }
      }
      document.getElementById("view-container")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function scrollToMonthCard() {
    requestAnimationFrame(() => {
      const card = document.querySelector("#view-container .month-focus-card");
      if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  function openSettingsModal() {
    document.getElementById("setting-currency").value = state.settings.currency;
    document.getElementById("setting-unit").value = String(state.settings.unit);
    document.getElementById("setting-start-month").value = String(state.settings.startMonth);
    document.getElementById("setting-week-start").value = String(state.settings.weekStart);
    updateUnitHelpText();
    applyTheme();
    document.getElementById("settings-modal-backdrop").classList.remove("hidden");
  }

  function updateUnitHelpText() {
    const u = Math.max(1, Math.floor(Number(document.getElementById("setting-unit").value) || 1));
    const days = buildCalendarModel(state.year).totalDays;
    document.getElementById("setting-unit-help").textContent =
      `Day 1 = ${u}, Day 2 = ${u * 2}, Day 32 = ${u * 32}, Total = ${(cumulativeUnits(days) * u).toLocaleString("en-IN")}`;
  }

  // ---------- Export / Import ----------

  function downloadBlob(content, filename, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportJSON() {
    const payload = {
      app: "DayStick",
      version: 1,
      year: state.year,
      settings: state.settings,
      stuckMap: state.stuckMap,
      exportedAt: new Date().toISOString(),
    };
    downloadBlob(JSON.stringify(payload, null, 2), `daystick-${state.year}.json`, "application/json");
    showToast(`Exported daystick-${state.year}.json`, false);
  }

  function exportCSV() {
    const model = buildCalendarModel(state.year);
    const header = ["ContinuousDay", "MonthOrder", "Month", "CalendarDate", "Amount", "Status", "StuckOn", "Note"];
    const rows = [];
    for (let d = 1; d <= model.totalDays; d++) {
      const e = model.daysByNum.get(d);
      const rec = state.stuckMap[d];
      const safeNote = (rec?.note || "").replace(/"/g, '""');
      rows.push([
        e.dayNum,
        e.monthOrder,
        MONTH_NAMES[e.monthIndex],
        e.iso,
        e.amount,
        rec ? "Stuck" : "Unstuck",
        rec?.stuckOn || "",
        `"${safeNote}"`,
      ].join(","));
    }
    downloadBlob([header.join(","), ...rows].join("\n"), `daystick-${state.year}.csv`, "text/csv;charset=utf-8");
    showToast(`Exported daystick-${state.year}.csv`, false);
  }

  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (!data || typeof data.stuckMap !== "object") {
          throw new Error("Invalid backup file");
        }
        if (data.settings) {
          state.settings = { ...defaultSettings, ...data.settings };
          saveSettings();
        }
        if (data.year && Number.isInteger(Number(data.year))) {
          state.year = Number(data.year);
        }
        state.stuckMap = data.stuckMap;
        saveYearData();
        document.getElementById("settings-modal-backdrop").classList.add("hidden");
        renderAll();
        showToast(`Imported backup for ${state.year}`, false);
      } catch {
        showToast("Could not import — please pick a valid DayStick JSON file.", false);
      }
    };
    reader.readAsText(file);
  }

  // ---------- Event Wiring ----------

  function init() {
    // Populate start month selector
    const startSelect = document.getElementById("setting-start-month");
    startSelect.innerHTML = MONTH_NAMES.map((m, i) => `<option value="${i}">${m}</option>`).join("");

    // Year switcher
    document.getElementById("prev-year-btn").addEventListener("click", () => {
      state.year -= 1;
      state.stuckMap = loadYearData(state.year);
      state.undoStack = [];
      renderAll();
    });
    document.getElementById("next-year-btn").addEventListener("click", () => {
      state.year += 1;
      state.stuckMap = loadYearData(state.year);
      state.undoStack = [];
      renderAll();
    });

    // View tabs (desktop + mobile bottom nav)
    document.querySelectorAll(".tab-btn, .bottom-nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.view = btn.dataset.view;
        renderAll();
        if (state.view === "year") {
          scrollToFirstUnstuckDay();
        } else if (state.view === "month") {
          scrollToMonthCard();
        } else if (btn.classList.contains("bottom-nav-btn")) {
          document.getElementById("view-container")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    });

    // Mobile FAB jumps to exact amount input
    document.getElementById("mobile-amount-fab").addEventListener("click", () => {
      const card = document.querySelector(".matcher-card");
      const input = document.getElementById("exact-amount-input");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => input?.focus(), 260);
    });

    // Install prompts
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallUI();
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      updateInstallUI();
      showToast("DayStick installed!", false);
    });
    document.getElementById("install-app-btn")?.addEventListener("click", promptInstall);
    document.getElementById("settings-install-btn")?.addEventListener("click", promptInstall);

    // Handle PWA manifest shortcut URL parameters (?view=month|board|log, ?action=amount)
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get("view");
    if (["year", "month", "board", "log"].includes(viewParam)) {
      state.view = viewParam;
    }
    if (params.get("action") === "amount") {
      setTimeout(() => {
        const input = document.getElementById("exact-amount-input");
        input?.scrollIntoView({ behavior: "smooth", block: "center" });
        input?.focus();
      }, 200);
    }

    // Quick next unstuck
    document.getElementById("quick-stick-next-btn").addEventListener("click", (e) => {
      const d = Number(e.currentTarget.dataset.day);
      if (d) applyStickBatch([d], { stuckOn: state.stickDate });
    });

    // Exact amount input
    const amountInput = document.getElementById("exact-amount-input");
    amountInput.addEventListener("input", () => {
      state.searchAmount = amountInput.value;
      const model = buildCalendarModel(state.year);
      renderMatcherResults(model);
      // Update tile highlights without tearing down input focus
      document.querySelectorAll(".day-tile").forEach((el) => {
        el.classList.toggle("is-match", state.matchedDays.has(Number(el.dataset.day)));
      });
    });

    document.getElementById("clear-amount-btn").addEventListener("click", () => {
      state.searchAmount = "";
      amountInput.value = "";
      renderAll();
      amountInput.focus();
    });

    document.getElementById("stick-date-input").addEventListener("change", (e) => {
      state.stickDate = e.target.value || todayISO;
    });

    // Month nav
    document.getElementById("prev-month-btn").addEventListener("click", () => {
      state.focusedMonth = (state.focusedMonth + 11) % 12;
      renderAll();
    });
    document.getElementById("next-month-btn").addEventListener("click", () => {
      state.focusedMonth = (state.focusedMonth + 1) % 12;
      renderAll();
    });
    document.getElementById("jump-today-btn").addEventListener("click", () => {
      state.year = todayDate.getFullYear();
      state.stuckMap = loadYearData(state.year);
      const offset = (todayDate.getMonth() - state.settings.startMonth + 12) % 12;
      state.focusedMonth = offset;
      renderAll();
    });

    // Filter pills
    document.querySelectorAll("#status-filter-pills .chip-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filter = btn.dataset.filter;
        document.querySelectorAll("#status-filter-pills .chip-btn").forEach((b) => {
          b.classList.toggle("is-active", b === btn);
        });
        renderAll();
      });
    });

    // Click mode toggle
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.clickMode = btn.dataset.mode;
        renderAll();
      });
    });

    // Header actions
    document.getElementById("print-btn").addEventListener("click", () => window.print());
    document.getElementById("settings-btn").addEventListener("click", openSettingsModal);

    // Day modal
    document.getElementById("day-modal-close").addEventListener("click", closeDayModal);
    document.getElementById("day-modal-cancel-btn").addEventListener("click", closeDayModal);
    document.getElementById("day-modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "day-modal-backdrop") closeDayModal();
    });
    document.getElementById("day-modal-save-btn").addEventListener("click", () => {
      if (!state.activeModalDay) return;
      const stuckOn = document.getElementById("day-modal-stuck-date").value || state.stickDate;
      const note = document.getElementById("day-modal-note").value.trim();
      applyStickBatch([state.activeModalDay], { stuckOn, note });
      closeDayModal();
    });
    document.getElementById("day-modal-unstick-btn").addEventListener("click", () => {
      if (!state.activeModalDay) return;
      applyUnstick(state.activeModalDay);
      closeDayModal();
    });

    // Settings modal
    document.getElementById("settings-modal-close").addEventListener("click", () => {
      document.getElementById("settings-modal-backdrop").classList.add("hidden");
    });
    document.getElementById("settings-modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "settings-modal-backdrop") e.currentTarget.classList.add("hidden");
    });
    document.getElementById("setting-currency").addEventListener("change", (e) => {
      state.settings.currency = e.target.value;
      saveSettings();
      renderAll();
    });
    document.getElementById("setting-unit").addEventListener("input", () => {
      updateUnitHelpText();
    });
    document.getElementById("setting-unit").addEventListener("change", (e) => {
      state.settings.unit = Math.max(1, Math.min(10000, Math.floor(Number(e.target.value) || 1)));
      e.target.value = String(state.settings.unit);
      saveSettings();
      renderAll();
    });
    document.getElementById("setting-start-month").addEventListener("change", (e) => {
      state.settings.startMonth = Number(e.target.value) || 0;
      saveSettings();
      renderAll();
    });
    document.getElementById("setting-week-start").addEventListener("change", (e) => {
      state.settings.weekStart = Number(e.target.value) === 1 ? 1 : 0;
      saveSettings();
      renderAll();
    });
    document.querySelectorAll("#sticker-swatches .swatch-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.stickerColor = btn.dataset.sticker;
        saveSettings();
        applyTheme();
      });
    });
    document.getElementById("theme-toggle-btn").addEventListener("click", () => {
      state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
      saveSettings();
      applyTheme();
    });

    // Backup actions
    document.getElementById("export-json-btn").addEventListener("click", exportJSON);
    document.getElementById("export-csv-btn").addEventListener("click", exportCSV);
    document.getElementById("import-json-input").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) importJSON(file);
      e.target.value = "";
    });
    document.getElementById("reset-year-btn").addEventListener("click", () => {
      const count = Object.keys(state.stuckMap).length;
      if (count === 0) {
        showToast("Year is already empty", false);
        return;
      }
      const snapshot = {};
      for (const [k, v] of Object.entries(state.stuckMap)) {
        snapshot[k] = { ...v };
      }
      state.undoStack.push({ type: "batch", snapshot });
      state.stuckMap = {};
      saveYearData();
      document.getElementById("settings-modal-backdrop").classList.add("hidden");
      renderAll();
      showToast(`Cleared ${count} stickers from ${state.year}`, true);
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
      if (e.key === "Escape") {
        closeDayModal();
        document.getElementById("settings-modal-backdrop").classList.add("hidden");
      } else if (e.key === "/" && !inInput) {
        e.preventDefault();
        amountInput.focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !inInput) {
        e.preventDefault();
        undoLastAction();
      }
    });

    renderAll();
    updateInstallUI();
    registerServiceWorker();
  }

  init();
})();
