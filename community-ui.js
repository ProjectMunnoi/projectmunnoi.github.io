import { assetUrl, encode } from "./community-api.js";
const main = document.querySelector("main");
const difficulty = Object.freeze({
  easy: "Fácil",
  normal: "Normal",
  hard: "Difícil",
  expert: "Experto",
});
const roleNames = Object.freeze({
  user: "Jugador",
  moderator: "Moderador",
  admin: "Administrador",
});
const numbers = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const escapeMap = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => escapeMap[ch]);
}
function num(n) {
  return Number.isFinite(Number(n)) ? numbers.format(Number(n)) : "—";
}
function bytes(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${num(value)} B`;
  if (value < 1000 ** 2) return `${num(value / 1000)} kB`;
  if (value < 1000 ** 3) return `${num(value / 1000 ** 2)} MB`;
  return `${num(value / 1000 ** 3)} GB`;
}
function date(value) {
  if (value == null || value === "") return "—";
  let input = value;
  if (typeof value === "number") input = value > 1e11 ? value : value * 1000;
  else if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value))
    input = value.replace(" ", "T") + "Z";
  const parsed = new Date(input);
  return Number.isFinite(parsed.getTime()) ? dates.format(parsed) : "—";
}
function duration(value) {
  const seconds = Math.max(0, Math.round(Number(value) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function badge(value) {
  const key = Object.hasOwn(difficulty, value) ? value : "";
  return `<span class="difficulty ${key}">${esc(difficulty[key] || "Sin dificultad")}</span>`;
}
function href(section, id) {
  return `#/${section}/${encode(id)}`;
}
function btn(url, label, style = "outline") {
  return `<a class="btn ${style}" href="${esc(url)}">${esc(label)}</a>`;
}
function options(items, selected) {
  return Object.entries(items)
    .map(
      ([id, title]) =>
        `<option value="${esc(id)}"${id === String(selected) ? " selected" : ""}>${esc(title)}</option>`,
    )
    .join("");
}
function head(eyebrow, title, description = "") {
  return `<header class="page-head"><p class="eyebrow">${esc(eyebrow)}</p><h1>${esc(title)}</h1>${description ? `<p>${esc(description)}</p>` : ""}</header>`;
}
function state(title, detail, action = "") {
  return `<div class="state"><div><strong>${esc(title)}</strong><p>${esc(detail)}</p></div>${action}</div>`;
}
function loading(target) {
  target.innerHTML = '<p class="loading" role="status">Cargando…</p>';
}
function failure(target, error, retry) {
  if (!target.isConnected || error.name === "AbortError") return;
  target.innerHTML = state(
    "No se pudo cargar",
    error.message,
    retry
      ? '<button type="button" class="btn outline small" data-retry>Reintentar</button>'
      : "",
  );
  if (retry) target.querySelector("[data-retry]").onclick = retry;
}
function cover(url, title) {
  const src = assetUrl(url);
  return `<div class="cover"><span aria-hidden="true">Y.</span>${src ? `<img src="${esc(src)}" alt="${esc("Portada de " + title)}" loading="lazy" decoding="async">` : ""}</div>`;
}
function cards(items, section = "level") {
  return `<div class="tiles">${items
    .map((level) => {
      const url = href(section, level.id);
      return `<article class="tile"><a href="${esc(url)}" aria-label="${esc(level.title)}">${cover(level.coverUrl, level.title)}</a><div class="tile-body">${badge(level.difficulty)}
      <h3><a href="${esc(url)}">${esc(level.title)}</a></h3><p class="by">Por <a href="${esc(href("profile", level.authorId))}">${esc(level.authorName)}</a></p>
      <div class="tile-foot"><span>${num(level.bpm)} BPM</span><span>${num(level.downloads)} descargas</span></div></div></article>`;
    })
    .join("")}</div>`;
}
function note(target, message, kind = "info") {
  target.textContent = message;
  target.dataset.kind = kind;
}
function requireSignIn(message) {
  const next = location.hash.startsWith("#/") ? location.hash.slice(1) : "/";
  return state(
    "Inicia sesión",
    message,
    btn(`#/auth?next=${encode(next)}`, "Entrar", "lime"),
  );
}
function title(value) {
  document.title = value
    ? `${value} · YARM Community`
    : "YARM Community · Yet Another Rhythm Mania";
}
function formValues(form) {
  return Object.fromEntries(new FormData(form));
}
function safeNext(value) {
  if (
    typeof value !== "string" ||
    !/^\/(?:$|(?:connect|level|ranking|explore|rankings|publish|edit|profile|admin)(?:[/?]|$))/.test(
      value,
    )
  )
    return "/";
  return value;
}
export {
  main,
  difficulty,
  roleNames,
  esc,
  num,
  bytes,
  date,
  duration,
  badge,
  href,
  btn,
  options,
  head,
  state,
  loading,
  failure,
  cover,
  cards,
  note,
  requireSignIn,
  title,
  formValues,
  safeNext,
};
