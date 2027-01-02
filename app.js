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
  const STORAGE_KEY_LOG_PREFIX = "daystick.log.v1.";

  const todayDate = new Date();
  const todayISO = toISODate(todayDate);

  const defaultSettings = {
    currency: "₹",
    unit: 1,
    startMonth: 0, // 0 = January -> Feb starts at Day 32
    weekStart: 0,  // 0 = Sunday, 1 = Monday
    theme: "light",
    stickerColor: "emerald",
    goalMode: "daily",           // "daily" | "lakh" | "custom"
    customGoal: 100000,          // Used when goalMode === "custom"
    goalDistribution: "scaled",  // "scaled" (1->365 proportional) | "equal" (goal / days)
    hasSelectedGoal: false,      // Prompt goal selector on first arrival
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
    showTotalStuck: false, // Hidden as **** by default; eye icon toggles visibility
    logQuery: "",
    logFilters: {
      month: "all",       // "all" | "1".."12"
      stuckDate: "",      // "" | "YYYY-MM-DD"
      range: "all",       // "all" | "low" | "mid" | "high"
      action: "all",      // "all" | "stuck" | "unstuck"
      notesOnly: false,
      sort: "serial-asc", // "serial-asc" | "serial-desc" | "day-asc" | "amount-desc"
    },
    settings: loadSettings(),
    stuckMap: {},    // Live calendar state: { [dayNum]: { stuckOn: "YYYY-MM-DD", note: "", ts: number } }
    activityLog: [], // Immutable append-only log: [{ serial, action: "stuck"|"unstuck", dayNum, amount, stuckOn, note, ts }]
    lastStuckDays: new Set(),
    activeModalDay: null,
    goalDraft: {
      mode: "daily",
      customGoal: 100000,
      distribution: "scaled",
    },
  };

  // Load year data + immutable activity log
  state.stuckMap = loadYearData(state.year);
  state.activityLog = loadYearLog(state.year, state.stuckMap);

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

  function formatTimeFromTs(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return "";
    try {
      return new Date(Number(ts)).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
      }).toUpperCase();
    } catch {
      return "";
    }
  }

  function formatDateTime(iso, ts) {
    const datePart = formatReadableDate(iso);
    const timePart = formatTimeFromTs(ts);
    return timePart ? `${datePart} · ${timePart}` : datePart;
  }

  const moneyFormat = new Intl.NumberFormat("en-IN");

  function formatMoney(amount, withSymbol = true) {
    const formatted = moneyFormat.format(Number(amount));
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
  /**
   * Computes exact integer daily amounts across totalDays that ALWAYS sum exactly to targetGoal.
   * - daily: dayNum * unit (classic 1, 2, 3, ..., 365)
   * - equal: targetGoal divided evenly across totalDays (largest remainder +1 distribution)
   * - scaled: targetGoal apportioned proportionally to 1..totalDays (preserves ascending calendar curve!)
   */
  function computeDailyAmounts(totalDays, goalMode, customGoal, distribution, unit) {
    if (goalMode === "daily") {
      const arr = new Array(totalDays);
      let sum = 0;
      for (let d = 1; d <= totalDays; d++) {
        const val = d * unit;
        arr[d - 1] = val;
        sum += val;
      }
      return { amounts: arr, totalGoal: sum, targetMode: "daily", distribution: "scaled" };
    }

    const rawTarget = goalMode === "lakh" ? 100000 : Number(customGoal);
    const targetGoal = Math.max(totalDays, Math.round(Number.isFinite(rawTarget) ? rawTarget : 100000));

    if (distribution === "equal") {
      const base = Math.floor(targetGoal / totalDays);
      const rem = targetGoal - base * totalDays;
      const arr = new Array(totalDays);
      for (let i = 0; i < totalDays; i++) {
        // Put +1 on the first `rem` days (or last `rem` — putting on last keeps small-to-large progression!)
        arr[i] = i >= totalDays - rem ? base + 1 : base;
      }
      return { amounts: arr, totalGoal: targetGoal, targetMode: goalMode, distribution: "equal" };
    }

    // Proportional / Largest Remainder apportionment (weights 1..totalDays)
    const weightSum = cumulativeUnits(totalDays);
    const arr = new Array(totalDays);
    const fracs = new Array(totalDays);
    let flooredSum = 0;

    for (let d = 1; d <= totalDays; d++) {
      const exact = (targetGoal * d) / weightSum;
      const fl = Math.floor(exact);
      arr[d - 1] = fl;
      fracs[d - 1] = { idx: d - 1, frac: exact - fl, d };
      flooredSum += fl;
    }

    const rem = targetGoal - flooredSum;
    // Distribute remaining +1s to largest fractional parts (tie-break: later days first)
    fracs.sort((a, b) => b.frac - a.frac || b.d - a.d);
    for (let i = 0; i < rem; i++) {
      arr[fracs[i].idx] += 1;
    }

    return { amounts: arr, totalGoal: targetGoal, targetMode: goalMode, distribution: "scaled" };
  }

  function getActiveGoalTarget(totalDays, opts = state.settings) {
    const mode = opts.goalMode || "daily";
    const dist = opts.goalDistribution === "equal" ? "equal" : "scaled";
    return computeDailyAmounts(totalDays, mode, opts.customGoal, dist, opts.unit);
  }

  // Reuse the last calendar until something that affects it changes.
  let modelCache = null;

  function buildCalendarModel(year, startMonth = state.settings.startMonth) {
    const s = state.settings;
    const key = JSON.stringify([year, startMonth, s.goalMode, s.goalDistribution, s.customGoal, s.unit]);
    if (modelCache?.key !== key) modelCache = { key, model: createCalendarModel(year, startMonth) };
    return modelCache.model;
  }

  function createCalendarModel(year, startMonth) {
    const months = [];
    const daysByNum = new Map();
    let totalDays = 0;
    for (let offset = 0; offset < 12; offset++) {
      const calMonth = (startMonth + offset) % 12;
      const calYear = startMonth + offset >= 12 ? year + 1 : year;
      totalDays += daysInMonth(calYear, calMonth);
    }

    const plan = getActiveGoalTarget(totalDays);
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
        const amount = plan.amounts[dayNum - 1];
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

    return {
      months,
      daysByNum,
      totalDays,
      totalGoal: plan.totalGoal,
      goalMode: plan.targetMode,
      goalDistribution: plan.distribution,
    };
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
        currency: String(parsed.currency ?? defaultSettings.currency).replace(/[<>&"']/g, "").slice(0, 4),
        unit: Math.max(1, Math.floor(Number(parsed.unit) || 1)),
        startMonth: Math.min(11, Math.max(0, Math.floor(Number(parsed.startMonth) || 0))),
        weekStart: parsed.weekStart === 1 ? 1 : 0,
        goalMode: ["daily", "lakh", "custom"].includes(parsed.goalMode) ? parsed.goalMode : "daily",
        customGoal: Math.max(365, Math.round(Number(parsed.customGoal) || 100000)),
        goalDistribution: parsed.goalDistribution === "equal" ? "equal" : "scaled",
        hasSelectedGoal: Boolean(parsed.hasSelectedGoal),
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

  function loadYearLog(year, fallbackStuckMap = {}) {
    try {
      const raw = localStorage.getItem(`${STORAGE_KEY_LOG_PREFIX}${year}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore parse error and fall through to migration
    }
    // Seed initial append-only log from any pre-existing stuckMap entries
    const migrated = Object.entries(fallbackStuckMap)
      .map(([dStr, rec]) => ({
        dayNum: Number(dStr),
        action: "stuck",
        amount: Number(dStr) * state.settings.unit,
        stuckOn: rec?.stuckOn || todayISO,
        note: rec?.note || "",
        ts: rec?.ts || Date.now(),
      }))
      .filter((e) => Number.isFinite(e.dayNum) && e.dayNum >= 1)
      .sort((a, b) => (a.ts || 0) - (b.ts || 0) || a.dayNum - b.dayNum)
      .map((e, idx) => ({ ...e, serial: idx + 1 }));
    if (migrated.length > 0) {
      localStorage.setItem(`${STORAGE_KEY_LOG_PREFIX}${year}`, JSON.stringify(migrated));
    }
    return migrated;
  }

  function saveYearLog() {
    localStorage.setItem(`${STORAGE_KEY_LOG_PREFIX}${state.year}`, JSON.stringify(state.activityLog));
  }

  function appendLogEntry({ dayNum, action, amount, stuckOn, note, ts }) {
    const nextSerial = state.activityLog.length > 0
      ? Math.max(...state.activityLog.map((e) => Number(e.serial) || 0)) + 1
      : 1;
    state.activityLog.push({
      serial: nextSerial,
      dayNum,
      action,
      amount,
      stuckOn: stuckOn || todayISO,
      note: note || "",
      ts: ts || Date.now(),
    });
    saveYearLog();
  }

  // ---------- Exact Amount Matcher ----------

  function computeExactMatches(rawAmount, model) {
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) return null;

    if (!Number.isInteger(amount)) {
      return { invalidReason: "Enter a whole number amount." };
    }

    if (model.goalMode === "daily" && amount % state.settings.unit !== 0) {
      const unit = state.settings.unit;
      const lower = Math.floor(amount / unit) * unit;
      const upper = lower + unit;
      return {
        invalidReason: `${formatMoney(amount)} is not divisible by your step unit (${formatMoney(unit)}). Closest matchable amounts: ${lower > 0 ? formatMoney(lower) + " or " : ""}${formatMoney(upper)}.`,
      };
    }

    const unstuckEntries = [];
    const stuckMatches = [];
    let remainingAmount = 0;

    for (let d = 1; d <= model.totalDays; d++) {
      const entry = model.daysByNum.get(d);
      if (!state.stuckMap[d]) {
        unstuckEntries.push(entry);
        remainingAmount += entry.amount;
      } else if (entry.amount === amount) {
        stuckMatches.push(entry);
      }
    }

    const exactDay = unstuckEntries.find((e) => e.amount === amount) || null;
    const exactAvailable = Boolean(exactDay);
    const exactAlreadyStuck = !exactAvailable && stuckMatches.length > 0;
    const displayExactDay = exactDay || stuckMatches[0] || null;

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

    if (amount <= remainingAmount) {
      // 1. Consecutive unstuck run (sliding window across day numbers)
      let runSum = 0;
      let winStart = 0;
      for (let i = 0; i < unstuckEntries.length; i++) {
        if (i > 0 && unstuckEntries[i].dayNum !== unstuckEntries[i - 1].dayNum + 1) {
          winStart = i;
          runSum = 0;
        }
        runSum += unstuckEntries[i].amount;
        while (runSum > amount && winStart <= i) {
          runSum -= unstuckEntries[winStart].amount;
          winStart++;
        }
        if (runSum === amount && i - winStart + 1 >= 2 && i - winStart + 1 <= 12) {
          addCombo(
            `${i - winStart + 1} consecutive days`,
            unstuckEntries.slice(winStart, i + 1).map((e) => e.dayNum)
          );
          break;
        }
      }

      // 2. 2-sticker pairs matching exact amount using actual day amounts
      const byAmt = new Map();
      for (const e of unstuckEntries) {
        if (!byAmt.has(e.amount)) byAmt.set(e.amount, []);
        byAmt.get(e.amount).push(e.dayNum);
      }

      let pairCount = 0;
      for (const e of unstuckEntries) {
        if (pairCount >= 2) break;
        const need = amount - e.amount;
        if (need <= 0) continue;
        const candidates = byAmt.get(need);
        if (!candidates) continue;
        const partner = candidates.find((d) => d > e.dayNum);
        if (partner !== undefined) {
          addCombo("2-sticker pair", [e.dayNum, partner]);
          pairCount++;
        }
      }

      // 3. Large + small 2-sticker pair
      if (pairCount === 0 || amount > 100) {
        for (let i = unstuckEntries.length - 1; i >= 0; i--) {
          const e = unstuckEntries[i];
          const need = amount - e.amount;
          if (need <= 0 || need >= e.amount) continue;
          const candidates = byAmt.get(need);
          const partner = candidates?.find((d) => d !== e.dayNum);
          if (partner !== undefined) {
            addCombo("Big + small pair", [partner, e.dayNum]);
            break;
          }
        }
      }

      // 4. Greedy max-first combo (handles large sums cleanly)
      if (combos.length < 4) {
        const sortedDesc = [...unstuckEntries].sort((a, b) => b.amount - a.amount || b.dayNum - a.dayNum);
        let rem = amount;
        const picked = [];
        for (const e of sortedDesc) {
          if (e.amount <= rem) {
            picked.push(e.dayNum);
            rem -= e.amount;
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
      exactDay: displayExactDay,
      exactAvailable,
      exactAlreadyStuck,
      combos: combos.slice(0, 4),
      exceedsRemaining: amount > remainingAmount,
      remainingAmount,
    };
  }

  // ---------- Mutations + Undo ----------

  function applyStickBatch(dayNums, options = {}) {
    const model = buildCalendarModel(state.year);
    const stuckOn = options.stuckOn || state.stickDate || todayISO;
    const note = options.note !== undefined ? options.note : undefined;

    const changed = [];
    const prevStats = computeStats(model);
    const baseTs = Date.now();

    dayNums.forEach((d, idx) => {
      if (d < 1 || d > model.totalDays) return;
      if (state.stuckMap[d]) return;
      const entryTs = baseTs + idx;
      const amount = model.daysByNum.get(d).amount;
      const entryNote = note !== undefined ? note : "";
      state.stuckMap[d] = {
        stuckOn,
        note: entryNote,
        ts: entryTs,
      };
      appendLogEntry({
        dayNum: d,
        action: "stuck",
        amount,
        stuckOn,
        note: entryNote,
        ts: entryTs,
      });
      changed.push(d);
    });

    if (!changed.length) return;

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

    const totalAmt = changed.reduce((sum, d) => sum + model.daysByNum.get(d).amount, 0);
    const label = changed.length === 1
      ? `Stuck #${changed[0]} (${formatMoney(totalAmt)})`
      : `Stuck ${changed.length} stickers (${formatMoney(totalAmt)})`;

    const extra = completedMonth ? ` · ${completedMonth.name} complete!` : "";
    showToast(`${label}${extra}`);
    renderAll();
  }

  function applyUnstick(dayNum) {
    const existing = state.stuckMap[dayNum];
    if (!existing) return;
    const model = buildCalendarModel(state.year);
    const amount = model.daysByNum.get(dayNum)?.amount ?? (dayNum * state.settings.unit);
    delete state.stuckMap[dayNum];
    saveYearData();
    // Append-only log: record the unstick event without modifying or deleting prior logs
    appendLogEntry({
      dayNum,
      action: "unstuck",
      amount,
      stuckOn: todayISO,
      note: existing.note || "",
      ts: Date.now(),
    });
    triggerHaptic(8);
    showToast(`Unstuck #${dayNum}`);
    renderAll();
  }

  function computeStats(model) {
    let stuckCount = 0;
    let stuckAmount = 0;
    let nextUnstuck = null;
    const completedMonthOrders = new Set();

    for (let d = 1; d <= model.totalDays; d++) {
      const entry = model.daysByNum.get(d);
      if (state.stuckMap[d]) {
        stuckCount++;
        stuckAmount += entry.amount;
      } else if (nextUnstuck === null) {
        nextUnstuck = entry;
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
  function showToast(message) {
    const region = document.getElementById("toast-region");
    region.innerHTML = "";
    const toast = document.createElement("div");
    toast.className = "toast";
    const span = document.createElement("span");
    span.textContent = message;
    toast.appendChild(span);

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

    // Active Goal Strip
    const badgeEl = document.getElementById("active-goal-badge");
    const detailEl = document.getElementById("active-goal-detail");
    if (badgeEl && detailEl) {
      if (model.goalMode === "daily") {
        badgeEl.textContent = "Daily Saving";
        detailEl.textContent = `1 → ${model.totalDays} continuous calendar · Goal ${formatMoney(model.totalGoal)}`;
      } else if (model.goalMode === "lakh") {
        badgeEl.textContent = "₹1 Lakh Goal";
        detailEl.textContent = `${model.goalDistribution === "equal" ? "Equal per day" : `Scaled 1 → ${model.totalDays}`} · Exact total ${formatMoney(model.totalGoal)}`;
      } else {
        badgeEl.textContent = "Custom Goal";
        detailEl.textContent = `${model.goalDistribution === "equal" ? "Equal per day" : `Scaled 1 → ${model.totalDays}`} · Exact total ${formatMoney(model.totalGoal)}`;
      }
    }

    // Summary Stats (Total Stuck masked as **** by default)
    const totalEl = document.getElementById("stat-total-stuck");
    const eyeBtn = document.getElementById("toggle-total-btn");
    const eyeOpen = document.getElementById("eye-icon-open");
    const eyeClosed = document.getElementById("eye-icon-closed");
    if (state.showTotalStuck) {
      totalEl.textContent = formatMoney(stats.stuckAmount);
      totalEl.classList.remove("is-masked");
      eyeBtn?.setAttribute("aria-pressed", "true");
      eyeBtn?.setAttribute("aria-label", "Hide total stuck amount");
      eyeBtn?.setAttribute("title", "Hide total stuck amount");
      eyeOpen?.classList.add("hidden");
      eyeClosed?.classList.remove("hidden");
    } else {
      totalEl.textContent = "****";
      totalEl.classList.add("is-masked");
      eyeBtn?.setAttribute("aria-pressed", "false");
      eyeBtn?.setAttribute("aria-label", "Show total stuck amount");
      eyeBtn?.setAttribute("title", "Show total stuck amount");
      eyeOpen?.classList.remove("hidden");
      eyeClosed?.classList.add("hidden");
    }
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

    // Toolbar visibility + live Stuck / Unstuck counts on filter pills
    const monthNav = document.getElementById("month-nav-controls");
    monthNav.classList.toggle("hidden", state.view !== "month");
    const filterPills = document.getElementById("status-filter-pills");
    filterPills.classList.toggle("hidden", state.view === "log");

    const countAllEl = document.getElementById("count-filter-all");
    const countUnstuckEl = document.getElementById("count-filter-unstuck");
    const countStuckEl = document.getElementById("count-filter-stuck");
    if (countAllEl) countAllEl.textContent = String(model.totalDays);
    if (countUnstuckEl) countUnstuckEl.textContent = String(stats.remainingCount);
    if (countStuckEl) countStuckEl.textContent = String(stats.stuckCount);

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
      state.view === "log"
        ? (state.clickMode === "details"
            ? "Filter options active · Log history is permanent"
            : "Switch to Details to show Activity Log filters")
        : (state.clickMode === "stick"
            ? "Click unstuck day to stick · Click stuck day for details & Unstick"
            : "Click any day to view or stick with note");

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
    const candidates = [1, 10, 32, 50, 100, 150, 200, model.totalDays]
      .filter((d, i, a) => d <= model.totalDays && a.indexOf(d) === i);

    const seenAmounts = new Set();
    const chips = [];
    for (const d of candidates) {
      const entry = model.daysByNum.get(d);
      if (!entry || seenAmounts.has(entry.amount)) continue;
      seenAmounts.add(entry.amount);
      const isStuck = Boolean(state.stuckMap[d]);
      chips.push(
        `<button type="button" class="quick-amt-chip" data-amt="${entry.amount}" title="Day #${d} (${isStuck ? "already stuck — finds combos" : "available"})">${formatMoney(entry.amount)}</button>`
      );
      if (chips.length >= 8) break;
    }

    row.innerHTML = `<span class="quick-amt-label">Try:</span>` + chips.join("");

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
      ${(state.settings.goalMode !== "daily" || state.settings.unit !== 1) ? `<span class="tile-amt">${formatMoney(entry.amount)}</span>` : ""}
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
        // Clicking an already-stuck day opens its details (locked view)
        openDayModal(dayNum);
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

  function getSerializedLogEntries(model) {
    return state.activityLog
      .map((rec, idx) => {
        const dayNum = Number(rec.dayNum);
        const day = model.daysByNum.get(dayNum);
        if (!day) return null;
        return {
          ...day,
          ...rec,
          serial: Number(rec.serial) || idx + 1,
          action: rec.action === "unstuck" ? "unstuck" : "stuck",
          amount: Number.isFinite(Number(rec.amount)) ? Number(rec.amount) : day.amount,
        };
      })
      .filter(Boolean);
  }

  function hasActiveLogFilters() {
    const f = state.logFilters;
    return (
      state.logQuery.trim() !== "" ||
      f.month !== "all" ||
      f.stuckDate !== "" ||
      f.range !== "all" ||
      f.action !== "all" ||
      f.notesOnly ||
      f.sort !== "serial-asc"
    );
  }

  function renderLogView(container, model) {
    const entries = getSerializedLogEntries(model);
    const stats = computeStats(model);
    const stuckLogCount = entries.filter((e) => e.action === "stuck").length;
    const unstuckLogCount = entries.filter((e) => e.action === "unstuck").length;
    const f = state.logFilters;
    const u = state.settings.unit;
    const q = state.logQuery.trim().toLowerCase();
    const showFilters = state.clickMode === "details";

    let filtered = entries.filter((e) => {
      if (q) {
        const hay = [
          String(e.serial),
          String(e.dayNum),
          e.action,
          e.shortLabel,
          e.fullLabel,
          e.stuckOn,
          formatTimeFromTs(e.ts),
          e.note || "",
          String(e.amount),
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (showFilters || hasActiveLogFilters()) {
        if (f.action !== "all" && e.action !== f.action) return false;
        if (f.month !== "all" && String(e.monthOrder) !== f.month) return false;
        if (f.stuckDate && e.stuckOn !== f.stuckDate) return false;
        if (f.range === "low" && e.dayNum > 100) return false;
        if (f.range === "mid" && (e.dayNum <= 100 || e.dayNum > 200)) return false;
        if (f.range === "high" && e.dayNum <= 200) return false;
        if (f.notesOnly && !(e.note || "").trim()) return false;
      }
      return true;
    });

    filtered = [...filtered].sort((a, b) => {
      switch (f.sort) {
        case "serial-desc": return b.serial - a.serial;
        case "day-asc": return a.dayNum - b.dayNum;
        case "amount-desc": return b.amount - a.amount || a.dayNum - b.dayNum;
        case "serial-asc":
        default: return a.serial - b.serial;
      }
    });

    const filteredTotal = filtered.reduce((sum, e) => sum + e.amount, 0);
    const monthOptions = model.months
      .map((m) => `<option value="${m.order}" ${f.month === String(m.order) ? "selected" : ""}>M${m.order} · ${m.name} (${m.startDay}–${m.endDay})</option>`)
      .join("");

    const card = document.createElement("div");
    card.className = "log-card";
    card.innerHTML = `
      <div class="log-header">
        <div>
          <h2>Sticker Activity Log (${entries.length})</h2>
          <span style="font-size:0.8rem;color:var(--ink-muted)">Permanent history serialized 1, 2, 3… · Currently ${stats.stuckCount} stuck, ${stats.remainingCount} unstuck</span>
        </div>
        <div class="log-header-actions">
          <input type="search" class="log-search" id="log-search-input" placeholder="Search S.No, #, action, date, or note…" value="${escapeHtml(state.logQuery)}" />
          ${!showFilters ? `<button type="button" class="chip-btn" id="open-log-filters-btn" title="Switch to Details view to open log filters">Filters</button>` : ""}
        </div>
      </div>
      ${showFilters ? `
        <div class="log-filter-panel" aria-label="Sticker activity log filters">
          <div class="log-filter-grid">
            <label class="log-filter-field">
              <span>Month</span>
              <select id="log-filter-month">
                <option value="all" ${f.month === "all" ? "selected" : ""}>All months</option>
                ${monthOptions}
              </select>
            </label>
            <label class="log-filter-field">
              <span>Logged Date</span>
              <input type="date" id="log-filter-date" value="${escapeHtml(f.stuckDate)}" />
            </label>
            <label class="log-filter-field">
              <span>Amount Range</span>
              <select id="log-filter-range">
                <option value="all" ${f.range === "all" ? "selected" : ""}>All amounts</option>
                <option value="low" ${f.range === "low" ? "selected" : ""}>${formatMoney(1 * u)} – ${formatMoney(100 * u)}</option>
                <option value="mid" ${f.range === "mid" ? "selected" : ""}>${formatMoney(101 * u)} – ${formatMoney(200 * u)}</option>
                <option value="high" ${f.range === "high" ? "selected" : ""}>${formatMoney(201 * u)} – ${formatMoney(model.totalDays * u)}</option>
              </select>
            </label>
            <label class="log-filter-field">
              <span>Sort By</span>
              <select id="log-filter-sort">
                <option value="serial-asc" ${f.sort === "serial-asc" ? "selected" : ""}>Serial 1 → N</option>
                <option value="serial-desc" ${f.sort === "serial-desc" ? "selected" : ""}>Serial N → 1</option>
                <option value="day-asc" ${f.sort === "day-asc" ? "selected" : ""}>Day # (Low → High)</option>
                <option value="amount-desc" ${f.sort === "amount-desc" ? "selected" : ""}>Amount (High → Low)</option>
              </select>
            </label>
          </div>
          <div class="log-filter-footer">
            <div class="log-filter-toggles">
              <button type="button" class="chip-btn ${f.action === "all" ? "is-active" : ""}" data-log-action="all">All <span class="pill-count">${entries.length}</span></button>
              <button type="button" class="chip-btn ${f.action === "stuck" ? "is-active" : ""}" data-log-action="stuck">Stuck <span class="pill-count">${stuckLogCount}</span></button>
              <button type="button" class="chip-btn ${f.action === "unstuck" ? "is-active" : ""}" data-log-action="unstuck">Unstuck <span class="pill-count">${unstuckLogCount}</span></button>
              <button type="button" class="chip-btn ${f.notesOnly ? "is-active" : ""}" id="log-filter-notes-btn">With notes</button>
              ${hasActiveLogFilters() ? `<button type="button" class="chip-btn" id="log-filter-reset-btn">Clear filters</button>` : ""}
            </div>
            <span>Calendar: <strong>${stats.stuckCount}</strong> stuck · <strong>${stats.remainingCount}</strong> unstuck · Showing <strong>${filtered.length}</strong> (${formatMoney(filteredTotal)})</span>
          </div>
        </div>
      ` : ""}
      <div class="log-table-wrap" id="log-table-slot"></div>
    `;

    const slot = card.querySelector("#log-table-slot");
    if (filtered.length === 0) {
      slot.innerHTML = `
        <div class="empty-state">
          <strong>${entries.length === 0 ? "No stickers logged yet" : "No matching entries"}</strong>
          <p>${entries.length === 0 ? "Enter an exact amount above or click any day on the calendar to stick your first sticker!" : "Try clearing your search or filter options."}</p>
        </div>
      `;
    } else {
      slot.innerHTML = `
        <table class="log-table">
          <thead>
            <tr>
              <th>S.No</th>
              <th>Action</th>
              <th>Sticker #</th>
              <th>Calendar Date</th>
              <th>Amount</th>
              <th>Logged On (Date & Time)</th>
              <th>Note</th>
              <th>Log</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((e) => {
              const timeStr = formatTimeFromTs(e.ts);
              const isStuckAction = e.action === "stuck";
              return `
                <tr>
                  <td><span class="log-serial-badge">${e.serial}</span></td>
                  <td><span class="log-action-pill ${isStuckAction ? "is-stuck" : "is-unstuck"}">${isStuckAction ? "Stuck" : "Unstuck"}</span></td>
                  <td><span class="log-sticker-pill">#${e.dayNum}</span></td>
                  <td>${escapeHtml(e.shortLabel)} <small style="color:var(--ink-muted)">(M${e.monthOrder})</small></td>
                  <td><strong>${formatMoney(e.amount)}</strong></td>
                  <td>
                    <div class="log-datetime">
                      <span>${escapeHtml(formatReadableDate(e.stuckOn))}</span>
                      ${timeStr ? `<small>${escapeHtml(timeStr)}</small>` : ""}
                    </div>
                  </td>
                  <td style="color:var(--ink-secondary)">${escapeHtml(e.note || "—")}</td>
                  <td><span class="log-locked-pill" title="Activity log entries cannot be edited or removed">🔒 Locked</span></td>
                </tr>
              `;
            }).join("")}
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

    card.querySelector("#open-log-filters-btn")?.addEventListener("click", () => {
      state.clickMode = "details";
      renderAll();
    });

    if (showFilters) {
      card.querySelectorAll("[data-log-action]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.logFilters.action = btn.dataset.logAction;
          renderLogView(container, model);
        });
      });
      card.querySelector("#log-filter-month")?.addEventListener("change", (e) => {
        state.logFilters.month = e.target.value;
        renderLogView(container, model);
      });
      card.querySelector("#log-filter-date")?.addEventListener("change", (e) => {
        state.logFilters.stuckDate = e.target.value;
        renderLogView(container, model);
      });
      card.querySelector("#log-filter-range")?.addEventListener("change", (e) => {
        state.logFilters.range = e.target.value;
        renderLogView(container, model);
      });
      card.querySelector("#log-filter-sort")?.addEventListener("change", (e) => {
        state.logFilters.sort = e.target.value;
        renderLogView(container, model);
      });
      card.querySelector("#log-filter-notes-btn")?.addEventListener("click", () => {
        state.logFilters.notesOnly = !state.logFilters.notesOnly;
        renderLogView(container, model);
      });
      card.querySelector("#log-filter-reset-btn")?.addEventListener("click", () => {
        state.logQuery = "";
        state.logFilters = {
          month: "all",
          stuckDate: "",
          range: "all",
          action: "all",
          notesOnly: false,
          sort: "serial-asc",
        };
        renderLogView(container, model);
      });
    }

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
      ? `Stuck (${formatDateTime(stuck.stuckOn, stuck.ts)})`
      : "Unstuck";

    const stuckDateInput = document.getElementById("day-modal-stuck-date");
    const noteInput = document.getElementById("day-modal-note");
    const lockedNotice = document.getElementById("day-modal-locked-notice");
    const unstickBtn = document.getElementById("day-modal-unstick-btn");
    const cancelBtn = document.getElementById("day-modal-cancel-btn");
    const saveBtn = document.getElementById("day-modal-save-btn");

    stuckDateInput.value = stuck?.stuckOn || state.stickDate || todayISO;
    stuckDateInput.disabled = Boolean(stuck);
    noteInput.value = stuck?.note || "";
    noteInput.readOnly = Boolean(stuck);
    noteInput.disabled = Boolean(stuck);
    lockedNotice.classList.toggle("hidden", !stuck);
    unstickBtn?.classList.toggle("hidden", !stuck);
    cancelBtn.classList.toggle("hidden", Boolean(stuck));
    saveBtn.textContent = stuck
      ? "Close"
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

  function openGoalModal() {
    state.goalDraft = {
      mode: state.settings.goalMode || "daily",
      customGoal: state.settings.customGoal || 100000,
      distribution: state.settings.goalDistribution === "equal" ? "equal" : "scaled",
    };
    const model = buildCalendarModel(state.year);
    const dailyGoal = cumulativeUnits(model.totalDays) * state.settings.unit;
    document.getElementById("goal-card-daily-amt").textContent = formatMoney(dailyGoal);
    document.getElementById("goal-currency-prefix").textContent = state.settings.currency || "#";
    document.getElementById("goal-custom-input").value = String(state.goalDraft.customGoal);
    updateGoalModalUI();
    document.getElementById("goal-modal-backdrop").classList.remove("hidden");
  }

  function closeGoalModal() {
    document.getElementById("goal-modal-backdrop").classList.add("hidden");
  }

  function updateGoalModalUI() {
    const draft = state.goalDraft;
    const totalDays = buildCalendarModel(state.year).totalDays;

    document.querySelectorAll(".goal-option-card").forEach((card) => {
      card.classList.toggle("is-active", card.dataset.goalMode === draft.mode);
    });

    const customPanel = document.getElementById("goal-custom-panel");
    const distPanel = document.getElementById("goal-dist-panel");
    customPanel.classList.toggle("hidden", draft.mode !== "custom");
    distPanel.classList.toggle("hidden", draft.mode === "daily");

    document.querySelectorAll("[data-goal-dist]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.goalDist === draft.distribution);
    });

    const customAmtLabel = document.getElementById("goal-card-custom-amt");
    if (customAmtLabel) {
      customAmtLabel.textContent = draft.mode === "custom"
        ? formatMoney(Math.max(totalDays, Math.round(Number(draft.customGoal) || 100000)))
        : "Your Amount";
    }

    const preview = computeDailyAmounts(
      totalDays,
      draft.mode,
      draft.customGoal,
      draft.distribution,
      state.settings.unit
    );
    const day1 = preview.amounts[0];
    const day32 = preview.amounts[31];
    const dayLast = preview.amounts[totalDays - 1];
    document.getElementById("goal-preview-box").innerHTML = `
      <div class="goal-preview-item">
        <span>Day #1</span>
        <strong>${formatMoney(day1)}</strong>
      </div>
      <div class="goal-preview-item">
        <span>Day #32 (M2)</span>
        <strong>${formatMoney(day32)}</strong>
      </div>
      <div class="goal-preview-item">
        <span>Day #${totalDays}</span>
        <strong>${formatMoney(dayLast)}</strong>
      </div>
      <div class="goal-preview-item is-total">
        <span>Exact Goal</span>
        <strong>${formatMoney(preview.totalGoal)}</strong>
      </div>
    `;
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
      version: 2,
      year: state.year,
      settings: state.settings,
      stuckMap: state.stuckMap,
      activityLog: state.activityLog,
      exportedAt: new Date().toISOString(),
    };
    downloadBlob(JSON.stringify(payload, null, 2), `daystick-${state.year}.json`, "application/json");
    showToast(`Exported daystick-${state.year}.json`);
  }

  function exportCSV() {
    const model = buildCalendarModel(state.year);
    const entries = getSerializedLogEntries(model);
    const header = ["Serial", "Action", "ContinuousDay", "MonthOrder", "Month", "CalendarDate", "Amount", "LoggedDate", "LoggedTime", "Note"];
    const rows = entries.map((e) => {
      const safeNote = (e.note || "").replace(/"/g, '""');
      return [
        e.serial,
        e.action,
        e.dayNum,
        e.monthOrder,
        MONTH_NAMES[e.monthIndex],
        e.iso,
        e.amount,
        e.stuckOn || "",
        e.ts ? formatTimeFromTs(e.ts) : "",
        `"${safeNote}"`,
      ].join(",");
    });
    downloadBlob([header.join(","), ...rows].join("\n"), `daystick-${state.year}-log.csv`, "text/csv;charset=utf-8");
    showToast(`Exported daystick-${state.year}-log.csv`);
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
          state.settings = loadSettings(); // apply the same checks as on startup
        }
        if (data.year && Number.isInteger(Number(data.year))) {
          state.year = Number(data.year);
          state.stuckMap = loadYearData(state.year);
          state.activityLog = loadYearLog(state.year, state.stuckMap);
        }
        // Append only new unstuck days & log records (never modify existing logs)
        let added = 0;
        for (const [dayKey, rec] of Object.entries(data.stuckMap)) {
          if (!state.stuckMap[dayKey] && rec && typeof rec === "object") {
            state.stuckMap[dayKey] = { ...rec };
            if (!Array.isArray(data.activityLog)) {
              appendLogEntry({
                dayNum: Number(dayKey),
                action: "stuck",
                amount: Number(dayKey) * state.settings.unit,
                stuckOn: rec.stuckOn || todayISO,
                note: rec.note || "",
                ts: rec.ts || Date.now(),
              });
            }
            added++;
          }
        }
        if (Array.isArray(data.activityLog)) {
          const existingKeys = new Set(state.activityLog.map((e) => `${e.dayNum}:${e.action}:${e.ts}`));
          for (const rec of data.activityLog) {
            const key = `${rec.dayNum}:${rec.action}:${rec.ts}`;
            if (!existingKeys.has(key)) {
              appendLogEntry({
                dayNum: Number(rec.dayNum),
                action: rec.action === "unstuck" ? "unstuck" : "stuck",
                amount: Number(rec.amount) || Number(rec.dayNum) * state.settings.unit,
                stuckOn: rec.stuckOn || todayISO,
                note: rec.note || "",
                ts: rec.ts || Date.now(),
              });
            }
          }
        }
        saveYearData();
        document.getElementById("settings-modal-backdrop").classList.add("hidden");
        renderAll();
        showToast(
          added > 0
            ? `Imported ${added} new sticker${added === 1 ? "" : "s"} for ${state.year}`
            : `No new stickers to add (existing logs stay locked)`
        );
      } catch {
        showToast("Could not import — please pick a valid DayStick JSON file.");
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
      state.activityLog = loadYearLog(state.year, state.stuckMap);
      renderAll();
    });
    document.getElementById("next-year-btn").addEventListener("click", () => {
      state.year += 1;
      state.stuckMap = loadYearData(state.year);
      state.activityLog = loadYearLog(state.year, state.stuckMap);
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

    // Hide/peek toggle for Total Stuck
    document.getElementById("toggle-total-btn")?.addEventListener("click", () => {
      state.showTotalStuck = !state.showTotalStuck;
      renderAll();
    });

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
      state.activityLog = loadYearLog(state.year, state.stuckMap);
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

    // Header actions & Goal selector modal
    document.getElementById("print-btn").addEventListener("click", () => window.print());
    document.getElementById("settings-btn").addEventListener("click", openSettingsModal);
    document.getElementById("open-goal-btn")?.addEventListener("click", openGoalModal);
    document.getElementById("goal-modal-close")?.addEventListener("click", () => {
      state.settings.hasSelectedGoal = true;
      saveSettings();
      closeGoalModal();
    });
    document.getElementById("goal-modal-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "goal-modal-backdrop") {
        state.settings.hasSelectedGoal = true;
        saveSettings();
        closeGoalModal();
      }
    });
    document.querySelectorAll(".goal-option-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.goalDraft.mode = card.dataset.goalMode;
        updateGoalModalUI();
      });
    });
    document.getElementById("goal-custom-input")?.addEventListener("input", (e) => {
      state.goalDraft.customGoal = Number(e.target.value) || 0;
      updateGoalModalUI();
    });
    document.querySelectorAll("[data-goal-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = Number(btn.dataset.goalPreset);
        state.goalDraft.mode = "custom";
        state.goalDraft.customGoal = val;
        document.getElementById("goal-custom-input").value = String(val);
        updateGoalModalUI();
      });
    });
    document.querySelectorAll("[data-goal-dist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.goalDraft.distribution = btn.dataset.goalDist;
        updateGoalModalUI();
      });
    });
    document.getElementById("goal-apply-btn")?.addEventListener("click", () => {
      const totalDays = buildCalendarModel(state.year).totalDays;
      if (state.goalDraft.mode === "custom" && (!Number.isFinite(Number(state.goalDraft.customGoal)) || Number(state.goalDraft.customGoal) < totalDays)) {
        showToast(`Enter at least ${formatMoney(totalDays)} for ${totalDays} days`);
        return;
      }
      state.settings.goalMode = state.goalDraft.mode;
      state.settings.customGoal = Math.max(totalDays, Math.round(Number(state.goalDraft.customGoal) || 100000));
      state.settings.goalDistribution = state.goalDraft.distribution === "equal" ? "equal" : "scaled";
      state.settings.hasSelectedGoal = true;
      saveSettings();
      closeGoalModal();
      renderAll();
      const updated = buildCalendarModel(state.year);
      showToast(`Goal updated: ${formatMoney(updated.totalGoal)}`);
    });

    // Day modal
    document.getElementById("day-modal-close").addEventListener("click", closeDayModal);
    document.getElementById("day-modal-cancel-btn").addEventListener("click", closeDayModal);
    document.getElementById("day-modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "day-modal-backdrop") closeDayModal();
    });
    document.getElementById("day-modal-save-btn").addEventListener("click", () => {
      if (!state.activeModalDay) return;
      if (state.stuckMap[state.activeModalDay]) {
        closeDayModal();
        return;
      }
      const stuckOn = document.getElementById("day-modal-stuck-date").value || state.stickDate;
      const note = document.getElementById("day-modal-note").value.trim();
      applyStickBatch([state.activeModalDay], { stuckOn, note });
      closeDayModal();
    });
    document.getElementById("day-modal-unstick-btn")?.addEventListener("click", () => {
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

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
      if (e.key === "Escape") {
        closeDayModal();
        closeGoalModal();
        document.getElementById("settings-modal-backdrop").classList.add("hidden");
      } else if (e.key === "/" && !inInput) {
        e.preventDefault();
        amountInput.focus();
      }
    });

    renderAll();
    updateInstallUI();
    registerServiceWorker();
    if (!state.settings.hasSelectedGoal) {
      openGoalModal();
    }
  }

  init();
})();
