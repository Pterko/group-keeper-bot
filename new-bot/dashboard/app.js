"use strict";
const S = 1e3,
  H = 36e5,
  D = 24 * H,
  MSK = 3 * H; // всё время на странице московское, поэтому сразу сдвинуто на 3 часа
const KINDS = {
  text: "Просто ответил",
  photo: "Посмотрел фото",
  link: "Прочитал ссылку",
  draw: "Нарисовал",
  edit: "Исправил фото",
  recap: "Пересказал чат",
  self: "Сам вставил слово",
};
const TASKS = {
  text: "Ответ",
  photo: "Фото",
  link: "Ссылка",
  draw: "Рисунок",
  edit: "Правка фото",
  recap: "Пересказ",
  self: "Своя реплика",
};
const FAILS = {
  unreachable: "модель не отвечала",
  timeout: "слишком долго",
  rejected: "модель не приняла запрос",
  empty: "пустой ответ",
  telegram: "не отправилось в Telegram",
};
const DRAW = {
  person: "лимит человека",
  chat: "лимит чата",
  bot: "общий лимит",
  edits: "лимит правок фото",
  noPhoto: "непонятно, какое фото",
  refused: "отказ Cloudflare",
  failed: "сбой Cloudflare",
};
const LINK = {
  unknown: "такой ссылки в чате не было",
  blocked: "сайт не пускает",
  missing: "страницы нет",
  timeout: "слишком долго",
  notText: "там файл",
  empty: "на странице нет текста",
  tooLong: "страница слишком большая",
};
const BOTS = { prod: "Прод", dev: "Dev" };
let NOW = Date.now() + MSK,
  DAY0 = NOW - (NOW % D),
  LIMIT = { bot: 0, chat: 0, person: 0, edits: 0, free: 0 },
  DATA = {};
const picDay = (t) => Math.floor((t - 3 * H) / D); // лимиты сбрасываются в 03:00 по Москве
const at = (v) => (v == null ? null : new Date(v).getTime() + MSK);
// запись из базы в тот вид, из которого считается страница
function convert(r) {
  const t = at(r.askedAt),
    start = at(r.startedAt),
    end = at(r.finishedAt);
  const issue = r.drawProblem
    ? "Не нарисовал: " + (DRAW[r.drawProblem] ?? "сбой")
    : r.linkProblem
      ? "Ссылка не открылась: " + (LINK[r.linkProblem] ?? "сбой")
      : r.retried
        ? "Ответ пришлось переделать"
        : null;
  return {
    id: r._id,
    t,
    start,
    end,
    wait: start - t,
    all: end - t,
    busy: r.modelMs ?? 0,
    chat: String(r.chatId),
    user: r.userId == null ? null : String(r.userId),
    self: !!r.own,
    kind: r.own ? "self" : r.kind,
    fail: r.fail ? FAILS[r.fail] ?? "сбой" : null,
    down: r.fail === "unreachable" || r.fail === "timeout",
    issue,
    missed: !!(r.drawProblem || r.linkProblem),
    pic: r.picture ? (r.kind === "edit" ? "edit" : "new") : null,
    cloud: !!r.picture && (r.kind === "edit" || !!r.cloudflare),
    read: r.readMs,
    write: r.writeMs,
    tps: r.writeMs ? ((r.completionTokens ?? 0) / r.writeMs) * S : null,
    cached: r.cachedTokens ?? 0,
    fresh: r.promptTokens ?? 0,
    isNew: !!r.newDialog,
    trimmed: !!r.trimmed,
  };
}
function accept(answer) {
  NOW = answer.now + MSK;
  DAY0 = NOW - (NOW % D);
  LIMIT = answer.limits;
  for (const [name, bot] of Object.entries(answer.bots)) {
    const known = (DATA[name] ??= {
      done: [],
      ids: new Set(),
      chats: {},
      users: {},
      updates: [],
      state: null,
    });
    known.failed = !!bot.failed;
    if (bot.failed) continue;
    known.answeredAt = answer.now;
    for (const r of bot.records) {
      if (known.ids.has(r._id)) continue;
      known.ids.add(r._id);
      const x = convert(r);
      known.done.push(x);
      known.chats[x.chat] =
        (r.isPrivate ? "Личка: " : "") + (r.chatTitle || "без названия");
      if (x.user) known.users[x.user] = r.userName || "Аноним";
    }
    // страница может быть открыта месяцами, старше двух периодов ничего не нужно
    known.done = known.done
      .filter((x) => x.t > DAY0 - 60 * D)
      .sort((a, b) => a.t - b.t);
    known.updates = bot.starts
      .filter((s, i) => i && s.version !== bot.starts[i - 1].version)
      .map((s) => [at(s.at), (s.version ?? "").slice(0, 7)]);
    known.state = bot.state && {
      seen: at(bot.state.seenAt),
      started: at(bot.state.startedAt),
      version: (bot.state.version ?? "").slice(0, 7),
      down: at(bot.state.modelDownSince),
      waiting: bot.state.unanswered ?? 0,
      oldest: at(bot.state.oldestAskedAt),
    };
  }
}
const nameOf = (key, id) =>
  (key === "chat" ? DATA[st.bot].chats[id] : DATA[st.bot].users[id]) ?? id;
// ---------- мелочи ----------
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const k in props)
    k === "style"
      ? (n.style.cssText = props[k])
      : k in n
        ? (n[k] = props[k])
        : n.setAttribute(k, props[k]);
  n.append(...kids);
  return n;
};
const svg = (tag, at = {}, text) => {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in at) n.setAttribute(k, at[k]);
  if (text != null) n.textContent = text;
  return n;
};
const num = (v, d = 0) =>
  v.toLocaleString("ru-RU", {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  });
const sec = (ms) => (ms < 9950 ? num(ms / S, 1) + " с" : num(ms / S) + " с");
const quant = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};
const two = (n) => String(n).padStart(2, "0"),
  hm = (t) => {
    const d = new Date(t);
    return two(d.getUTCHours()) + ":" + two(d.getUTCMinutes());
  };
const dm = (t, o = { day: "numeric", month: "short" }) =>
  new Date(t)
    .toLocaleDateString("ru-RU", { timeZone: "UTC", ...o })
    .replace(".", "");
const many = (n, a, b, c) =>
  num(n) +
  " " +
  (n % 10 === 1 && n % 100 !== 11
    ? a
    : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20)
      ? b
      : c);
const ago = (ms) =>
  ms < 6e4
    ? "только что"
    : ms < H
      ? many(Math.floor(ms / 6e4), "минуту", "минуты", "минут") + " назад"
      : ms < D
        ? many(Math.floor(ms / H), "час", "часа", "часов") + " назад"
        : many(Math.floor(ms / D), "день", "дня", "дней") + " назад";
const icon = (k, size = 14) => {
  const s = svg("svg", {
    class: "i",
    width: size,
    height: size,
    viewBox: "0 0 14 14",
    "aria-hidden": "true",
  });
  s.append(
    k === "warn"
      ? svg("path", {
          d: "M7 .8L13.6 12.9H.4z",
          fill: "var(--warn)",
          stroke: "var(--warn)",
          "stroke-linejoin": "round",
        })
      : svg("circle", {
          cx: 7,
          cy: 7,
          r: 7,
          fill: `var(--${{ bad: "bad", past: "ink2" }[k] ?? "good"})`,
        }),
    svg("path", {
      d:
        k === "warn"
          ? "M7 5v3.6M7 10.7v.1"
          : k === "past"
            ? "M7 3.8v3.4l2.2 1.4"
            : k === "bad"
              ? "M4.5 4.5l5 5M9.5 4.5l-5 5"
              : "M3.8 7.3l2.2 2.2 4.3-4.6",
      stroke: k === "warn" ? "#0b0b0b" : k === "past" ? "var(--card)" : "#fff",
      "stroke-width": 1.6,
      fill: "none",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );
  return s;
};
const tip = document.getElementById("tip");
function showTip(x, y, title, rows) {
  tip.replaceChildren(
    el("div", { className: "sub" }, title),
    ...rows.map(([v, l, c]) => {
      const d = el("div");
      if (c)
        d.append(el("span", { className: "key", style: `background:${c}` }));
      d.append(el("b", {}, v), " " + l);
      return d;
    }),
  );
  const b = tip.getBoundingClientRect();
  tip.style.left =
    Math.max(8, Math.min(innerWidth - b.width - 8, x + 14)) + "px";
  tip.style.top = (y - b.height - 12 < 8 ? y + 18 : y - b.height - 12) + "px";
  tip.style.opacity = 1;
}
const hideTip = () => (tip.style.opacity = 0);
// мышь и стрелки на клавиатуре ведут по одним и тем же точкам
function explore(root, count, at, point, show, row) {
  let i = -1;
  const go = (n, x, y) => {
      i = n;
      const p = point(n);
      show(n);
      const b = root.getBoundingClientRect();
      showTip(x ?? b.left + p.x, y ?? b.top + p.y, p.title, p.rows);
    },
    off = () => {
      hideTip();
      show(-1);
    };
  const move = (e) => {
    const b = root.getBoundingClientRect(),
      n = at(e.clientX - b.left, e.clientY - b.top);
    n == null || n < 0 || n >= count ? off() : go(n, e.clientX, e.clientY);
  };
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerdown", move);
  root.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "touch") off();
  });
  root.addEventListener("blur", off);
  root.addEventListener("keydown", (e) => {
    const s = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ...(row ? { ArrowDown: row, ArrowUp: -row } : {}),
    }[e.key];
    if (s) {
      e.preventDefault();
      const n = i < 0 ? (s > 0 ? 0 : count - 1) : i + s;
      if (n >= 0 && n < count) go(n);
    }
  });
}
function ticks(max, n = 4) {
  max = Math.max(max, n);
  const raw = max / n,
    p = 10 ** Math.floor(Math.log10(raw)),
    st = [1, 2, 5, 10].map((k) => k * p).find((k) => k >= raw),
    o = [];
  for (let v = 0; v < max + st; v += st) o.push(v);
  return o;
}
const table = (head, rows) =>
  el(
    "div",
    { className: "scroll" },
    el(
      "table",
      {},
      el("thead", {}, el("tr", {}, ...head.map((h) => el("th", {}, h)))),
      el(
        "tbody",
        {},
        ...rows.map((r) => el("tr", {}, ...r.map((c) => el("td", {}, c)))),
      ),
    ),
  );
function card(cls, title, sub, draw, tab, extra) {
  const plot = el("div", { className: "plot" }),
    box = el("section", { className: "card " + cls }),
    btn = el("button", {
      className: "link",
      type: "button",
      "data-k": "tab " + title,
    });
  let on = !!st.tabs[title];
  btn.textContent = on ? "График" : "Таблица";
  const paint = () => {
    plot.replaceChildren();
    on ? plot.append(tab()) : draw(plot, plot.clientWidth || 600);
  };
  btn.onclick = () => {
    on = st.tabs[title] = !on;
    btn.textContent = on ? "График" : "Таблица";
    paint();
  };
  box.append(
    el(
      "div",
      { className: "top" },
      el("div", {}, el("h2", {}, title), el("p", { className: "sub" }, sub)),
      tab ? btn : extra ?? "",
    ),
    plot,
  );
  box.paint = paint;
  return box;
}
function frame(w, h, max, fmt) {
  const L = 40,
    B = 24,
    T = 16,
    R = 8,
    tk = ticks(max),
    top = tk.at(-1),
    s = svg("svg", { height: h, viewBox: `0 0 ${w} ${h}`, tabindex: 0 }),
    y = (v) => T + (h - T - B) * (1 - v / top);
  for (const v of tk) {
    s.append(
      svg("line", {
        x1: L,
        x2: w - R,
        y1: y(v),
        y2: y(v),
        stroke: v ? "var(--grid)" : "var(--axis)",
      }),
      svg("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, fmt(v)),
    );
  }
  return { s, y, L, R, B, T, w, h };
}
function xlabels(f, b, band) {
  const step = Math.ceil(46 / band);
  b.forEach((x, i) => {
    if ((b.length - 1 - i) % step === 0)
      f.s.append(
        svg(
          "text",
          { x: f.L + band * (i + 0.5), y: f.h - 6, "text-anchor": "middle" },
          x.short,
        ),
      );
  });
}
const PARTS = [
  ["ok", "Ответил", "var(--s1)"],
  ["bad", "Без ответа", "var(--bad)"],
  ["own", "Сам вставил слово", "var(--s3)"],
];
function marks(f, b, band) {
  b.forEach((x, i) => {
    if (x.update)
      f.s.append(
        svg("path", {
          d: `M${f.L + band * (i + 0.5)} ${f.h - f.B + 1}l4 5h-8z`,
          fill: "var(--ink2)",
        }),
      );
  });
}
const updKey = (b) =>
  b.some((x) => x.update)
    ? [
        (() => {
          const k = svg("svg", { width: 10, height: 8, viewBox: "0 0 10 8" });
          k.append(svg("path", { d: "M5 1l4 6H1z", fill: "var(--ink2)" }));
          return el("span", {}, k, " Обновление бота");
        })(),
      ]
    : [];
const updRow = (x) =>
  x.update ? [[hm(x.update[0]), "обновление бота, версия " + x.update[1]]] : [];
function columns(plot, w, b) {
  const all = (x) => x.ok + x.bad + x.own,
    f = frame(w, 230, Math.max(...b.map(all)), (v) => num(v)),
    band = (w - f.L - f.R) / b.length,
    bw = Math.min(24, Math.max(3, band - Math.max(2, band * 0.3))),
    best = b.reduce((m, x, i) => (x.n > b[m].n ? i : m), 0),
    bars = [],
    base = (x) => (x.now ? 0.55 : 1);
  f.s.setAttribute("role", "img");
  f.s.setAttribute(
    "aria-label",
    "Вопросы по времени, стрелками можно пройти по столбцам",
  );
  b.forEach((x, i) => {
    const X = f.L + band * (i + 0.5) - bw / 2,
      g = svg("g");
    g.style.opacity = base(x);
    let sum = 0;
    const last = PARTS.findLastIndex(([k]) => x[k]);
    PARTS.forEach(([k, , c], j) => {
      if (!x[k]) return;
      const from = f.y(sum) - (sum ? 2 : 0),
        to = Math.min(from - 1, f.y(sum + x[k])),
        r = j === last ? Math.min(4, from - to, bw / 2) : 0;
      sum += x[k];
      g.append(
        svg("path", {
          d: `M${X} ${from}V${to + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${from}z`,
          fill: c,
        }),
      );
    });
    bars.push(g);
    f.s.append(g);
  });
  if (b[best].n)
    f.s.append(
      svg(
        "text",
        {
          class: "strong",
          x: f.L + band * (best + 0.5),
          y: f.y(all(b[best])) - 5,
          "text-anchor": "middle",
        },
        num(b[best].n),
      ),
    );
  xlabels(f, b, band);
  marks(f, b, band);
  const seen = PARTS.filter(([k]) => b.some((x) => x[k]));
  plot.append(
    f.s,
    el(
      "div",
      { className: "legend" },
      ...(seen.length > 1 ? seen : []).map(([, l, c]) =>
        el(
          "span",
          {},
          el("i", { className: "sq", style: `background:${c}` }),
          l,
        ),
      ),
      ...updKey(b),
    ),
  );
  explore(
    f.s,
    b.length,
    (x) => Math.floor((x - f.L) / band),
    (i) => ({
      x: f.L + band * (i + 0.5),
      y: f.y(all(b[i])),
      title: b[i].long + (b[i].now ? ", ещё идёт" : ""),
      rows: [
        [num(b[i].n), "вопросов"],
        ...PARTS.slice(1)
          .filter(([k]) => b[i][k])
          .map(([k, l, c]) => [num(b[i][k]), l.toLowerCase(), c]),
        ...updRow(b[i]),
      ],
    }),
    (n) =>
      bars.forEach(
        (p, i) => (p.style.opacity = n < 0 || n === i ? base(b[i]) : 0.35),
      ),
  );
}
function lines(plot, w, b) {
  const set = [
      ["p90", "у каждого десятого дольше", "var(--s2)"],
      ["mid", "обычно", "var(--s1)"],
    ],
    f = frame(
      w,
      230,
      Math.max(1e3, ...b.map((x) => Math.max(x.p90 ?? 0, x.mid ?? 0))) / S,
      (v) => num(v) + " с",
    ),
    band = (w - f.L - f.R) / b.length,
    X = (i) => f.L + band * (i + 0.5);
  f.s.setAttribute("role", "img");
  f.s.setAttribute(
    "aria-label",
    "Время ответа, стрелками можно пройти по точкам",
  );
  const hair = svg("line", {
    y1: f.T,
    y2: f.h - f.B,
    stroke: "var(--axis)",
    visibility: "hidden",
  });
  f.s.append(hair);
  for (const [k, , c] of set) {
    let d = "",
      pen = false,
      last = -1;
    b.forEach((x, i) => {
      if (x[k] == null) {
        pen = false;
        return;
      }
      d += (pen ? "L" : "M") + X(i) + " " + f.y(x[k] / S);
      pen = true;
      last = i;
    });
    f.s.append(
      svg("path", {
        d,
        fill: "none",
        stroke: c,
        "stroke-width": 2,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      }),
    );
    b.forEach((x, i) => {
      if (
        x[k] != null &&
        (i === last || (b[i - 1]?.[k] == null && b[i + 1]?.[k] == null))
      )
        f.s.append(
          svg("circle", {
            cx: X(i),
            cy: f.y(x[k] / S),
            r: 4,
            fill: c,
            stroke: "var(--card)",
            "stroke-width": 2,
          }),
        );
    });
  }
  xlabels(f, b, band);
  marks(f, b, band);
  plot.append(
    f.s,
    el(
      "div",
      { className: "legend" },
      ...set
        .filter(([k]) => b.some((x) => x[k] != null))
        .map(([, l, c]) =>
          el(
            "span",
            {},
            el("i", { className: "key", style: `background:${c}` }),
            l[0].toUpperCase() + l.slice(1),
          ),
        ),
      ...updKey(b),
    ),
  );
  explore(
    f.s,
    b.length,
    (x) => Math.floor((x - f.L) / band),
    (i) => ({
      x: X(i),
      y: f.y((b[i].p90 ?? b[i].mid ?? 0) / S),
      title: b[i].long,
      rows: [
        ...(b[i].mid == null
          ? [["Нет", "ответов"]]
          : set
              .filter(([k]) => b[i][k] != null)
              .map(([k, l, c]) => [sec(b[i][k]), l, c])),
        ...updRow(b[i]),
      ],
    }),
    (n) => {
      hair.setAttribute("visibility", n < 0 ? "hidden" : "visible");
      if (n >= 0) {
        hair.setAttribute("x1", X(n));
        hair.setAttribute("x2", X(n));
      }
    },
  );
}
const WD = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"],
  WDL = [
    "понедельник",
    "вторник",
    "среда",
    "четверг",
    "пятница",
    "суббота",
    "воскресенье",
  ];
function heat(plot, w, m, max) {
  const L = 28,
    cw = (w - L) / 24,
    ch = 24,
    s = svg("svg", {
      height: 7 * ch + 22,
      viewBox: `0 0 ${w} ${7 * ch + 22}`,
      tabindex: 0,
      role: "img",
      "aria-label":
        "Вопросы по дням недели и часам, стрелками можно пройти по клеткам",
    }),
    cells = [],
    lvl = (v) => (v ? Math.max(1, Math.ceil((v / max) * 6)) : 0);
  m.forEach((row, d) => {
    s.append(svg("text", { x: 0, y: d * ch + 16 }, WD[d]));
    row.forEach((v, h) => {
      const c = svg("rect", {
        x: L + h * cw + 1,
        y: d * ch + 1,
        width: cw - 2,
        height: ch - 2,
        rx: 3,
        fill: `var(--h${lvl(v)})`,
      });
      cells.push(c);
      s.append(c);
    });
  });
  for (let h = 0; h < 24; h += w < 480 ? 6 : 3)
    s.append(svg("text", { x: L + h * cw + 1, y: 7 * ch + 17 }, two(h)));
  plot.append(
    s,
    el(
      "div",
      { className: "legend" },
      el("span", {}, "Меньше"),
      el(
        "span",
        { className: "scale" },
        ...[0, 1, 2, 3, 4, 5, 6].map((i) =>
          el("i", { style: `background:var(--h${i})` }),
        ),
      ),
      el("span", {}, "Больше, до " + num(max, max < 10 ? 1 : 0) + " в час"),
    ),
  );
  explore(
    s,
    168,
    (x, y) => {
      const h = Math.floor((x - L) / cw),
        d = Math.floor(y / ch);
      return h < 0 || h > 23 || d < 0 || d > 6 ? null : d * 24 + h;
    },
    (i) => ({
      x: L + ((i % 24) + 0.5) * cw,
      y: Math.floor(i / 24) * ch,
      title: `${WDL[Math.floor(i / 24)]}, ${two(i % 24)}:00`,
      rows: [[num(m[Math.floor(i / 24)][i % 24], 1), "вопросов в среднем"]],
    }),
    (n) =>
      cells.forEach((c, i) => {
        c.setAttribute("stroke", i === n ? "var(--ink)" : "none");
        c.setAttribute("stroke-width", 1.5);
      }),
    24,
  );
}
// ---------- страница ----------
const PERIODS = { 1: "Сегодня", 7: "7 дней", 30: "30 дней" },
  st = { days: 7, chat: "", user: "", bot: "", log: false, tabs: {} },
  $ = (id) => document.getElementById(id);
const isPic = (x) => x.kind === "draw" || x.kind === "edit",
  sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
function buckets(list, from) {
  const step = st.days === 1 ? H : D,
    n = Math.ceil((NOW - from) / step),
    b = Array.from({ length: n }, (_, i) => {
      const t = from + i * step;
      return {
        t,
        items: [],
        now: i === n - 1,
        update: DATA[st.bot].updates.find(([u]) => u >= t && u < t + step),
        short:
          step === H
            ? two(i)
            : dm(t, { day: "numeric" }) +
              (st.days === 7
                ? " " + WD[(new Date(t).getUTCDay() + 6) % 7].toLowerCase()
                : ""),
        long:
          step === H
            ? `Сегодня, ${two(i)}:00–${two(i + 1)}:00`
            : dm(t, { day: "numeric", month: "long", weekday: "short" }),
      };
    });
  for (const x of list)
    b[Math.min(n - 1, Math.floor((x.t - from) / step))].items.push(x);
  for (const x of b) {
    const ask = x.items.filter((q) => !q.self),
      a = ask.filter((q) => !q.fail).map((q) => q.all);
    x.n = ask.length;
    x.ok = a.length;
    x.bad = x.n - x.ok;
    x.own = x.items.length - x.n;
    x.mid = quant(a, 0.5);
    x.p90 = a.length < 10 ? null : quant(a, 0.9);
  } // десятая часть от горстки ответов ничего не значит
  return b;
}
// сбой: модель три раза подряд не ответила
function outages(done) {
  const o = [];
  let run = [];
  for (const x of [...done, {}]) {
    if (x.down) {
      run.push(x);
      continue;
    }
    if (run.length > 2)
      o.push({
        from: run[0].t,
        to: run.at(-1).end,
        n: run.filter((q) => !q.self).length,
        open: !x.t,
      });
    run = [];
  }
  return o;
}
const day = (t) => (t >= DAY0 ? "" : t >= DAY0 - D ? "вчера, " : dm(t) + ", ");
const since = (t) =>
  (t >= DAY0 || t < DAY0 - D ? "с " : "со ") + day(t) + hm(t);
function now() {
  const { done, state, failed } = DATA[st.bot],
    good = done.findLast((x) => !x.fail && !x.self),
    out = outages(done).filter((o) => o.to > DAY0 - 6 * D),
    open = out.find((o) => o.open),
    waiting = state?.waiting ?? 0,
    oldest = waiting && state.oldest ? NOW - state.oldest : 0;
  const lost = !!state && NOW - state.seen > 2 * 6e4,
    down = !lost && state?.down,
    slow = !lost && (waiting > 2 || oldest > 6e4),
    notes = [];
  const today = done.filter((x) => picDay(x.t) === picDay(NOW)),
    refused = today.filter((x) => x.issue?.includes("лимит")).length;
  if (slow)
    notes.push([
      "warn",
      `${many(waiting, "вопрос ждёт", "вопроса ждут", "вопросов ждут")} ответа, первый уже ${oldest < 6e4 ? "меньше минуты" : many(Math.floor(oldest / 6e4), "минуту", "минуты", "минут")}`,
    ]);
  for (const [pic, title, max] of [
    ["new", "Новые картинки", LIMIT.bot],
    ["edit", "Правки фото", LIMIT.edits],
  ]) {
    const n = today.filter((x) => x.pic === pic).length;
    if (n >= max * 0.9)
      notes.push(["warn", `${title}: ${n} из ${max}, лимит сбросится в 03:00`]);
  }
  if (refused)
    notes.push([
      "warn",
      `Картинки: ${many(refused, "отказ", "отказа", "отказов")} из-за лимита`,
    ]);
  for (const o of out.slice(-2))
    notes.push([
      "past",
      `${dm(o.from)}, ${hm(o.from)}–${hm(o.to)} модель не отвечала, без ответа ${many(o.n, "вопрос", "вопроса", "вопросов")}`,
    ]);
  const [k, text] = failed
    ? ["bad", "База не отвечает, данные старые"]
    : !state
      ? ["warn", "Бот ещё ничего не записал"]
      : lost
        ? ["bad", `Бот не на связи ${since(state.seen)}`]
        : down
          ? ["bad", `Модель не отвечает ${since(down)}`]
          : open
            ? ["warn", "Последние вопросы остались без ответа"]
            : slow
              ? ["warn", "Бот не успевает отвечать"]
              : ["ok", "Сейчас всё в порядке"];
  if ($("verdict").textContent !== text)
    $("verdict").replaceChildren(icon(k, 20), text);
  const fact = (l, v) =>
      el("div", {}, el("span", { className: "sub" }, l), el("b", {}, v)),
    bots = Object.values(DATA),
    load = sum(
      bots.flatMap((b) => b.done),
      (x) => (x.end > NOW - H ? Math.min(x.busy, x.end - (NOW - H)) : 0),
    );
  $("now").replaceChildren(
    notes.length
      ? el(
          "ul",
          {},
          ...notes.map(([k, t]) => el("li", {}, icon(k), el("span", {}, t))),
        )
      : "",
    el(
      "div",
      { className: "facts" },
      fact(
        "Последний ответ",
        good
          ? `${day(good.end)}${hm(good.end)}, ${ago(Math.max(0, NOW - good.end))}`
          : "ещё не было",
      ),
      ...(state && !lost
        ? [
            fact("Сервер модели", down ? "не отвечает" : "отвечает"),
            fact("Ждут ответа", waiting ? num(waiting) : "никто"),
          ]
        : []),
      fact("Модель занята за час", num(Math.min(100, (load / H) * 100)) + "%"),
      ...(state
        ? [
            fact(
              "Бот запущен",
              `${day(state.started) || "сегодня, "}${hm(state.started)}, версия ${state.version}`,
            ),
          ]
        : []),
    ),
  );
}
function render() {
  hideTip();
  const focus = document.activeElement?.dataset?.k,
    scroll = scrollY;
  now();
  const all = DATA[st.bot].done,
    both = Object.values(DATA).flatMap((b) => b.done),
    first = all[0]?.t ?? NOW,
    from = DAY0 - (st.days - 1) * D,
    shift = st.days * D,
    inRange = all.filter((x) => x.t >= from),
    inChat = (x) => !st.chat || x.chat === st.chat,
    byUser = (x) => !st.user || x.user === st.user,
    mine = (x) => inChat(x) && byUser(x);
  const list = inRange.filter(mine),
    prev =
      first > from - shift
        ? 0
        : all.filter(
            (x) =>
              x.t >= from - shift && x.t < NOW - shift && mine(x) && !x.self,
          ).length,
    asked = list.filter((x) => !x.self),
    good = list.filter((x) => !x.fail),
    ok = asked.filter((x) => !x.fail),
    own = list.length - asked.length,
    b = buckets(list, from),
    nothing = () =>
      el(
        "p",
        { className: "empty" },
        "За этот период вопросов не было. Выберите другой период, чат или человека.",
      );
  $("since").hidden = !all.length || first <= from;
  $("since").textContent =
    `Запись идёт с ${dm(first, { day: "numeric", month: "long" })}, ${hm(first)}. Раньше этого данных нет.`;
  $("period").replaceChildren(
    ...Object.entries(PERIODS).map(([d, l]) => {
      const x = el(
        "button",
        {
          type: "button",
          "data-k": "p" + d,
          onclick() {
            st.days = +d;
            render();
          },
        },
        l,
      );
      x.setAttribute("aria-pressed", st.days === +d);
      return x;
    }),
  );
  // открытый список не трогаем, пока в нём ничего не изменилось
  const fill = (id, items) => {
      const now = [...$(id).options].map((o) => o.value + o.text).join();
      if (now !== items.map(([v, l]) => v + l).join())
        $(id).replaceChildren(
          ...items.map(([v, l]) => el("option", { value: v }, l)),
        );
      $(id).value = st[id];
    },
    byName = (o) =>
      Object.entries(o).sort((a, c) => a[1].localeCompare(c[1], "ru"));
  fill("chat", [["", "Все чаты"], ...byName(DATA[st.bot].chats)]);
  fill("user", [["", "Все люди"], ...byName(DATA[st.bot].users)]);
  fill(
    "bot",
    Object.keys(DATA).map((b) => [b, BOTS[b] ?? b]),
  );
  // главное
  const bad = asked.length - ok.length,
    waited = ok.filter((x) => x.wait > S),
    mid = quant(
      ok.map((x) => x.all),
      0.5,
    ),
    delta = prev ? Math.round((asked.length / prev - 1) * 100) : 0,
    none = "Вопросов не было";
  const tile = (l, v, unit, ...subs) =>
    el(
      "div",
      { className: "tile" },
      el("p", { className: "sub" }, l),
      el("p", { className: "v" }, v, unit ? el("small", {}, " " + unit) : ""),
      ...subs.filter(Boolean).map((t) => el("p", { className: "sub" }, t)),
    );
  $("tiles").replaceChildren(
    tile(
      "Без ответа",
      asked.length ? num(bad) : "—",
      "",
      asked.length
        ? bad
          ? `${num((bad / asked.length) * 100, 1)}% вопросов`
          : "Ответил на всё"
        : none,
    ),
    tile(
      "Обычно отвечает за",
      mid == null ? "—" : sec(mid).replace(" с", ""),
      mid == null ? "" : "с",
      mid == null
        ? "Ответов не было"
        : ok.length < 20
          ? ""
          : `Каждый десятый дольше ${sec(
              quant(
                ok.map((x) => x.all),
                0.9,
              ),
            )}`,
    ),
    tile(
      "Ждали в очереди",
      ok.length ? num((waited.length / ok.length) * 100) : "—",
      ok.length ? "%" : "",
      !ok.length
        ? "Ответов не было"
        : waited.length
          ? `Обычно ждали ${sec(
              quant(
                waited.map((x) => x.wait),
                0.5,
              ),
            )}`
          : "Никто не ждал",
    ),
    tile(
      "Вопросов боту",
      num(asked.length),
      "",
      asked.length && prev && delta
        ? `${delta > 0 ? "+" : "−"}${Math.abs(delta)}% ${st.days === 1 ? "к вчера на это же время" : `к прошлым ${st.days} дням`}`
        : "",
      own ? `Ещё ${many(own, "раз", "раза", "раз")} сам вставил слово` : "",
    ),
  );
  // нагрузка: чаты слушаются выбранного человека, люди выбранного чата
  const group = (key, items) => {
    const g = {};
    for (const x of items) if (x[key]) (g[x[key]] ??= []).push(x);
    const total = sum(Object.values(g).flat(), (x) => x.busy) || 1;
    return Object.entries(g)
      .map(([c, a]) => {
        const q = a.filter((x) => !x.self),
          o = q.filter((x) => !x.fail);
        return {
          c,
          n: q.length,
          own: a.length - q.length,
          mid: quant(
            o.map((x) => x.all),
            0.5,
          ),
          bad: q.length - o.length,
          part: sum(a, (x) => x.busy) / total,
        };
      })
      .sort((a, c) => c.n - a.n);
  };
  const load = (cls, title, key, rows, cols, hint, clear) => {
    const max = rows[0]?.n || 1,
      shown = rows.filter((x, i) => i < 10 || x.c === st[key]),
      rest = rows.length - shown.length,
      set = (v) => {
        st[key] = v;
        render();
      };
    return card(
      cls,
      title,
      st[key] ? `Выбрано: ${nameOf(key, st[key])}` : hint,
      (p) =>
        p.append(
          rows.length
            ? el(
                "table",
                {},
                el(
                  "thead",
                  {},
                  el(
                    "tr",
                    {},
                    el("th", {}, key === "chat" ? "Чат" : "Человек"),
                    el("th", { className: "barcell" }, ""),
                    ...cols.map(([h, , c]) =>
                      el("th", { className: c ?? "" }, h),
                    ),
                  ),
                ),
                el(
                  "tbody",
                  {},
                  ...shown.map((x) => {
                    const name = el(
                      "button",
                      {
                        className: "name",
                        type: "button",
                        "data-k": key + x.c,
                      },
                      nameOf(key, x.c),
                    );
                    name.setAttribute("aria-pressed", st[key] === x.c);
                    return el(
                      "tr",
                      {
                        className:
                          "chat" + (st[key] && st[key] !== x.c ? " off" : ""),
                        onclick: () => set(st[key] === x.c ? "" : x.c),
                      },
                      el("td", {}, name),
                      el(
                        "td",
                        { className: "barcell" },
                        el("div", {
                          className: "bar",
                          style: `width:${(x.n / max) * 100}%`,
                        }),
                      ),
                      ...cols.map(([, v, c]) =>
                        el("td", { className: c ?? "" }, v(x)),
                      ),
                    );
                  }),
                ),
              )
            : nothing(),
          rest > 0
            ? el(
                "p",
                { className: "sub", style: "margin-top:8px" },
                `И ещё ${key === "chat" ? many(rest, "чат", "чата", "чатов") : many(rest, "человек", "человека", "человек")} с меньшим числом вопросов`,
              )
            : "",
        ),
      null,
      st[key]
        ? el(
            "button",
            {
              className: "link",
              type: "button",
              "data-k": "all" + key,
              onclick: () => set(""),
            },
            clear,
          )
        : "",
    );
  };
  const share = (x) => num(x.part * 100) + "%",
    dash = (v) => (v ? num(v) : "—"),
    cg = group("chat", inRange.filter(byUser));
  const chats = load(
    "c8",
    "Нагрузка по чатам",
    "chat",
    cg,
    [
      ["Вопросов", (x) => num(x.n)],
      ["Без ответа", (x) => dash(x.bad)],
      ["Обычно за", (x) => (x.mid == null ? "—" : sec(x.mid)), "wide"],
      ...(cg.some((x) => x.own)
        ? [["Сам вставил", (x) => dash(x.own), "wide"]]
        : []),
      ["Времени модели", share, "wide"],
    ],
    "Нажмите на чат, чтобы увидеть всё только по нему",
    "Все чаты",
  );
  const people = load(
    "c4",
    "Нагрузка по людям",
    "user",
    group("user", inRange.filter(inChat)),
    [
      ["Вопросов", (x) => num(x.n)],
      ["Времени модели", share],
    ],
    "Кто чаще всего спрашивает",
    "Все люди",
  );
  // что делал и что не вышло
  const kinds = Object.entries(KINDS)
      .map(([k, l]) => ({
        k,
        l,
        n: good.filter((x) => x.kind === k && !x.missed).length,
        mid: quant(
          good.filter((x) => x.kind === k).map((x) => x.all),
          0.5,
        ),
      }))
      .filter((k) => k.n || k.k !== "self")
      .sort((a, c) => c.n - a.n),
    kt = Math.max(1, kinds[0].n);
  const did = card(
    "c6",
    "Что делал бот",
    "Сколько раз",
    (p) =>
      kinds.forEach((k) => {
        const e = el(
          "div",
          { className: "row" },
          el("span", {}, k.l),
          el("b", {}, num(k.n)),
          el("div", {
            className: "bar",
            style: `width:${(k.n / kt) * 100}%;min-width:${k.n ? 2 : 0}px`,
          }),
        );
        e.onpointermove = e.onpointerdown = (q) =>
          showTip(q.clientX, q.clientY, k.l, [
            [k.mid == null ? "—" : sec(k.mid), "обычное время ответа"],
          ]);
        e.onpointerleave = hideTip;
        p.append(e);
      }),
    () =>
      table(
        ["Действие", "Раз", "Обычно за"],
        kinds.map((k) => [k.l, num(k.n), k.mid == null ? "—" : sec(k.mid)]),
      ),
  );
  const trouble = {};
  for (const x of list) {
    const k = x.fail && !x.self ? "Без ответа: " + x.fail : x.issue;
    if (k) trouble[k] = (trouble[k] ?? 0) + 1;
  }
  const tr = Object.entries(trouble).sort((a, c) => c[1] - a[1]),
    fact = (a, v) => el("div", {}, el("dt", {}, a), el("dd", {}, v));
  const wrong = card("c6", "Что не получилось", "Сколько раз и почему", (p) =>
    p.append(
      tr.length
        ? el("dl", {}, ...tr.map(([k, n]) => fact(k, num(n))))
        : el(
            "p",
            { className: "empty" },
            list.length ? "Всё получилось" : "Вопросов не было",
          ),
    ),
  );
  // модель: занятость всегда общая, карта одна на прод и dev
  const hours = {};
  for (const x of both)
    if (x.t >= from)
      hours[Math.floor(x.start / H)] =
        (hours[Math.floor(x.start / H)] ?? 0) + x.busy;
  const peak = Object.entries(hours).sort((a, c) => c[1] - a[1])[0],
    avg = (k) => (good.length ? sum(good, (x) => x[k]) : 0),
    mid2 = (k) =>
      quant(
        good.map((x) => x[k]).filter((v) => v != null),
        0.5,
      ),
    flag = (k) => good.filter((x) => x[k]).length,
    tps = mid2("tps"),
    read = mid2("read"),
    write = mid2("write");
  const model = card(
    "c6",
    "Модель",
    st.chat || st.user
      ? "По выбранным вопросам, занятость общая"
      : "Скорость, кеш и занятость",
    (p) =>
      p.append(
        el(
          "dl",
          {},
          fact(
            "Занята в самый загруженный час",
            peak
              ? `${num(Math.min(100, (peak[1] / H) * 100))}%, ${dm(peak[0] * H)} в ${hm(peak[0] * H)}`
              : "—",
          ),
          fact("Скорость ответа", tps == null ? "—" : num(tps, 1) + " ток/с"),
          fact(
            "Обычно читает, потом пишет",
            read == null || write == null
              ? "—"
              : `${sec(read)} + ${sec(write)}`,
          ),
          fact(
            "Диалога взято из кеша",
            avg("cached") + avg("fresh")
              ? num((avg("cached") / (avg("cached") + avg("fresh"))) * 100) +
                  "%"
              : "—",
          ),
          fact(
            "Начинала диалог заново",
            many(flag("isNew"), "раз", "раза", "раз"),
          ),
          fact(
            "Забывала старую половину диалога",
            many(flag("trimmed"), "раз", "раза", "раз"),
          ),
        ),
      ),
  );
  // лимиты картинок: сутки с 03:00, фильтры не действуют
  const today = (pic) => (x) => x.pic === pic && picDay(x.t) === picDay(NOW),
    pt = all.filter(today("new")),
    topOf = (k) =>
      Object.entries(
        pt
          .filter((x) => x[k])
          .reduce((o, x) => ((o[x[k]] = (o[x[k]] ?? 0) + 1), o), {}),
      ).sort((a, c) => c[1] - a[1])[0];
  const meter = (l, n, max) => {
    const v = n / max,
      e = el(
        "div",
        { className: "row" },
        el("span", {}, l),
        el("b", {}, `${num(n)} из ${num(max)}`),
        el(
          "div",
          { className: "meter" + (v >= 1 ? " bad" : v >= 0.8 ? " warn" : "") },
          el("i", { style: `width:${Math.min(100, v * 100)}%` }),
        ),
      );
    return e;
  };
  const limits = card(
    "c6",
    "Лимиты картинок сегодня",
    "По всем чатам, сброс в 03:00",
    (p) => {
      const c = topOf("chat"),
        u = topOf("user");
      p.append(
        meter("Новые картинки, все вместе", pt.length, LIMIT.bot),
        meter(
          "Больше всех из чатов" + (c ? ": " + nameOf("chat", c[0]) : ""),
          c?.[1] ?? 0,
          LIMIT.chat,
        ),
        meter(
          "Больше всех из людей" + (u ? ": " + nameOf("user", u[0]) : ""),
          u?.[1] ?? 0,
          LIMIT.person,
        ),
        meter(
          "Правки фото, все вместе",
          all.filter(today("edit")).length,
          LIMIT.edits,
        ),
        meter(
          "Рисовал Cloudflare, прод и dev, бесплатно примерно",
          both.filter((x) => x.cloud && picDay(x.t) === picDay(NOW)).length,
          LIMIT.free,
        ),
      );
    },
  );
  // часы: среднее за 30 дней, незаконченный час не считается
  const m = WD.map(() => Array(24).fill(0)),
    full = NOW - (NOW % H),
    start = Math.max(DAY0 - 29 * D, first - (first % H)),
    cell = (t) => [
      (new Date(t).getUTCDay() + 6) % 7,
      new Date(t).getUTCHours(),
    ],
    seen = WD.map(() => Array(24).fill(0));
  for (let t = start; t < full; t += H) {
    const [d, h] = cell(t);
    seen[d][h]++;
  }
  for (const x of all)
    if (x.t >= start && x.t < full && mine(x) && !x.self) {
      const [d, h] = cell(x.t);
      m[d][h]++;
    }
  m.forEach((r, d) =>
    r.forEach((v, h) => (r[h] = seen[d][h] ? v / seen[d][h] : 0)),
  );
  const when = card(
    "c12",
    "Когда спрашивают",
    `Вопросов в час, среднее за ${start > DAY0 - 29 * D ? "время записи" : "30 дней"}, время московское`,
    (p, w) =>
      m.flat().some(Boolean)
        ? heat(p, w, m, Math.max(...m.flat()))
        : p.append(nothing()),
    () =>
      table(
        ["Час", ...WD],
        Array.from({ length: 24 }, (_, h) => [
          two(h) + ":00",
          ...m.map((r) => num(r[h], 1)),
        ]),
      ),
  );
  // запросы
  const rows = list
      .filter((x) => !st.log || x.issue || (x.fail && !x.self))
      .slice(-12)
      .reverse(),
    tabs = el(
      "div",
      { className: "seg", role: "group", "aria-label": "Какие запросы" },
      ...[
        ["Последние", false],
        ["Не получилось", true],
      ].map(([l, v]) => {
        const x = el(
          "button",
          {
            type: "button",
            "data-k": "log" + v,
            onclick() {
              st.log = v;
              render();
            },
          },
          l,
        );
        x.setAttribute("aria-pressed", st.log === v);
        return x;
      }),
    ),
    res = (x) =>
      x.fail
        ? ["bad", x.fail[0].toUpperCase() + x.fail.slice(1)]
        : x.issue
          ? ["warn", x.issue]
          : ["ok", "Ответил"];
  const log = card(
    "c12",
    "Запросы к модели",
    "Тексты вопросов здесь не показываются",
    (p) =>
      p.append(
        rows.length
          ? el(
              "table",
              {},
              el(
                "thead",
                {},
                el(
                  "tr",
                  {},
                  el("th", {}, "Когда"),
                  el("th", { className: "l" }, "Чат"),
                  el("th", { className: "l wide" }, "Кто"),
                  el("th", { className: "l wide" }, "Задача"),
                  el("th", { className: "wide" }, "Ждал"),
                  el("th", { className: "wide" }, "Всего"),
                  el("th", { className: "l" }, "Итог"),
                ),
              ),
              el(
                "tbody",
                {},
                ...rows.map((x) => {
                  const [k, t] = res(x);
                  return el(
                    "tr",
                    {},
                    el("td", {}, (x.t < DAY0 ? dm(x.t) + ", " : "") + hm(x.t)),
                    el("td", { className: "l" }, nameOf("chat", x.chat)),
                    el(
                      "td",
                      { className: "l wide" },
                      x.user ? nameOf("user", x.user) : "Бот сам",
                    ),
                    el("td", { className: "l wide" }, TASKS[x.kind]),
                    el(
                      "td",
                      { className: "wide" },
                      x.wait > S ? sec(x.wait) : "—",
                    ),
                    el("td", { className: "wide" }, sec(x.all)),
                    el(
                      "td",
                      { className: "l" },
                      el(
                        "span",
                        { className: "res" },
                        icon(k),
                        el("span", {}, t),
                      ),
                    ),
                  );
                }),
              ),
            )
          : list.length
            ? el("p", { className: "empty" }, "За этот период всё получилось")
            : nothing(),
      ),
    null,
    tabs,
  );
  const per = {
      1: "По часам, сегодня",
      7: "По дням, последние 7 дней",
      30: "По дням, последние 30 дней",
    }[st.days],
    any = (f) => (p, w) => (list.length ? f(p, w, b) : p.append(nothing()));
  const cards = [
    chats,
    people,
    card("c6", "Вопросы боту", per, any(columns), () =>
      table(
        ["Когда", "Вопросов", "Без ответа", "Сам вставил"],
        b.map((x) => [x.long, num(x.n), num(x.bad), num(x.own)]),
      ),
    ),
    card(
      "c6",
      "Время ответа",
      "От вопроса до ответа, вместе с очередью",
      any(lines),
      () =>
        table(
          ["Когда", "Обычно", "Каждый десятый дольше"],
          b.map((x) => [
            x.long,
            x.mid == null ? "—" : sec(x.mid),
            x.p90 == null ? "—" : sec(x.p90),
          ]),
        ),
    ),
    wrong,
    did,
    model,
    limits,
    when,
    log,
  ];
  $("grid").replaceChildren(...cards);
  cards.forEach((c) => c.paint());
  if (focus)
    document
      .querySelector(`[data-k="${CSS.escape(focus)}"]`)
      ?.focus({ preventScroll: true });
  scrollTo(0, scroll);
}
for (const id of ["chat", "user"])
  $(id).onchange = (e) => {
    st[id] = e.target.value;
    render();
  };
$("bot").onchange = (e) => {
  st.bot = e.target.value;
  st.chat = st.user = "";
  render();
};
addEventListener("pointerdown", (e) => {
  if (!e.target.closest?.(".plot")) hideTip();
});
let wide = innerWidth;
addEventListener("resize", () => {
  if (innerWidth !== wide && st.bot) {
    wide = innerWidth;
    render();
  }
});
// ---------- обновление ----------
let isLoading = false;
async function refresh() {
  if (isLoading || document.hidden) return;
  isLoading = true;
  let isConnected = false;
  try {
    // запас в пять минут, повторы отсеиваются по номеру записи
    const url = new URL("/api/data", location.origin);
    for (const [name, bot] of Object.entries(DATA))
      if (bot.answeredAt)
        url.searchParams.set("after_" + name, bot.answeredAt - 5 * 6e4);
    const response = await fetch(url, { signal: AbortSignal.timeout(2e4) });
    if (!response.ok) throw new Error(response.status);
    const answer = await response.json();
    isConnected = true;
    accept(answer);
    if (!DATA[st.bot]) st.bot = Object.keys(DATA)[0];
    $("stale").textContent = "Обновлено в " + hm(NOW);
    // пока человек водит по графику, меняем только верхний блок
    tip.style.opacity === "1" ? now() : render();
  } catch (error) {
    console.error(error);
    $("stale").textContent = isConnected
      ? "Ошибка на странице, подробности в консоли браузера"
      : st.bot
        ? `Нет связи с дашбордом, данные на ${hm(NOW)}`
        : "Нет связи с дашбордом";
  } finally {
    isLoading = false;
  }
}
refresh();
setInterval(refresh, 3e4);
document.addEventListener("visibilitychange", refresh);
