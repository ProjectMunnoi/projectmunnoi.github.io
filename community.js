import { api, assetUrl, encode, session } from "./community-api.js";
import {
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
} from "./community-ui.js";
import {
  account,
  connectGame,
  logout,
  moderation,
  publish,
} from "./community-account.js";
let navigation;
function accountNav() {
  const user = session.user;
  document.getElementById("account-nav").innerHTML =
    btn("#/publish", "＋ Publicar", "quiet small") +
    (user
      ? btn(href("profile", user.id), user.username, "light small")
      : btn(
          location.hash.startsWith("#/connect/")
            ? "#/auth?next=" + encode(location.hash.slice(1))
            : "#/auth",
          "Entrar",
          "light small",
        ));
}
function highlight(route) {
  const section = {
    home: "home",
    explore: "explore",
    level: "explore",
    rankings: "rankings",
    ranking: "rankings",
  }[route];
  document.querySelectorAll("[data-nav]").forEach((link) => {
    if (link.dataset.nav === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}
async function home(signal) {
  title();
  main.replaceChildren(document.getElementById("home").content.cloneNode(true));
  const target = document.getElementById("discovery");
  async function refresh() {
    loading(target);
    try {
      const { items } = await api("/levels?sort=recent", {
        signal,
        auth: false,
      });
      target.innerHTML = items.length
        ? cards(items.slice(0, 4))
        : state(
            "La primera pista está libre",
            "El catálogo aún no tiene niveles publicados.",
            btn("#/publish", "Publicar un nivel"),
          );
    } catch (error) {
      failure(target, error, refresh);
    }
  }
  await refresh();
}
async function explore(ranking, query, signal) {
  const route = ranking ? "rankings" : "explore";
  const section = ranking ? "ranking" : "level";
  const label = ranking ? "Rankings mundiales" : "Explorador de niveles";
  title(label);
  main.innerHTML =
    head(
      "Comunidad",
      label,
      ranking
        ? "Elige un nivel para consultar sus puntuaciones por versión."
        : "Encuentra mapas por nombre, dificultad y tempo.",
    ) +
    `<div class="page-body"><form id="filter" class="filters" role="search">
      <label>Buscar nivel<input type="search" name="q" maxlength="80" value="${esc(query.get("q"))}" placeholder="Título o autor"></label>
      <label>Dificultad<select name="difficulty">${options({ "": "Todas", ...difficulty }, query.get("difficulty") || "")}</select></label>
      <label class="numeric">BPM mín.<input name="minBpm" type="number" min="0" max="1500" step="any" value="${esc(query.get("minBpm"))}"></label>
      <label class="numeric">BPM máx.<input name="maxBpm" type="number" min="0" max="1500" step="any" value="${esc(query.get("maxBpm"))}"></label>
      <label>Ordenar<select name="sort">${options({ recent: "Recientes", downloads: "Más descargados", title: "Título", bpm: "BPM" }, query.get("sort") || "recent")}</select></label>
      <button class="btn lime" type="submit">Buscar</button></form>
      <div id="search-results" aria-live="polite"></div><div id="more" class="more"></div></div>`;
  const form = document.getElementById("filter"),
    target = document.getElementById("search-results"),
    more = document.getElementById("more");
  form.onsubmit = (event) => {
    event.preventDefault();
    const values = formValues(form);
    if (
      values.minBpm &&
      values.maxBpm &&
      Number(values.minBpm) > Number(values.maxBpm)
    ) {
      form.elements.maxBpm.setCustomValidity(
        "El BPM máximo debe alcanzar el mínimo.",
      );
      form.reportValidity();
      return;
    }
    const params = new URLSearchParams();
    if (query.has("author")) params.set("author", query.get("author"));
    Object.entries(values).forEach(([key, val]) => {
      if (String(val).trim()) params.set(key, String(val).trim());
    });
    const dest = `#/${route}?${params.toString()}`;
    if (location.hash === dest) render(false);
    else location.hash = dest;
  };
  form.oninput = () => form.elements.maxBpm.setCustomValidity("");
  const items = [];
  async function loadPage() {
    if (!items.length) loading(target);
    more.replaceChildren();
    const params = new URLSearchParams();
    ["q", "difficulty", "sort", "minBpm", "maxBpm", "author"].forEach((key) => {
      const val = query.get(key);
      if (val) params.set(key, val);
    });
    params.set("offset", String(items.length));
    try {
      const data = await api("/levels?" + params, { signal, auth: false });
      items.push(...data.items);
      target.innerHTML = items.length
        ? cards(items, section)
        : state(
            "Sin niveles para esta búsqueda",
            "Prueba otra dificultad o publica el primer mapa.",
            btn("#/publish", "Publicar nivel"),
          );
      if (data.hasMore && data.items.length) {
        more.innerHTML =
          '<button class="btn outline" type="button">Cargar más niveles</button>';
        more.firstElementChild.onclick = loadPage;
      }
    } catch (error) {
      failure(items.length ? more : target, error, loadPage);
    }
  }
  await loadPage();
}

function scoreTable(items) {
  if (!items.length)
    return state(
      "Clasificación abierta",
      "Todavía no hay puntuaciones registradas para esta versión.",
    );
  const showReplays = items.some((row) => row.replayId);
  const precision = new Intl.NumberFormat("es-CO", {
    maximumFractionDigits: 4,
  });
  const rows = items
    .map(
      (s, index) => `<tr>
    <td>${num(index + 1)}</td><td><a class="text-link" href="${esc(href("profile", s.userId))}">${esc(s.username)}</a></td>
    <td class="tabular">${num(s.score)}</td><td class="tabular">${precision.format(s.accuracy)} %</td>
    <td>${num(s.maxCombo)}</td><td>${num(s.hits)} / ${num(s.misses)}</td>
    <td>${esc(Array.isArray(s.modifiers) ? s.modifiers.join(", ") || "—" : s.modifiers || "—")}</td>
    <td>${esc(s.gameVersion) || "—"}</td><td>${esc(date(s.createdAt))}</td>
    ${showReplays ? `<td>${esc(s.replayId) || "—"}</td>` : ""}</tr>`,
    )
    .join("");
  return `<p class="hint">Mejor partida de cada jugador sin modificadores.</p><div class="table-scroll" tabindex="0" role="region" aria-label="Clasificación por puntuación"><table>
    <thead><tr><th scope="col">Puesto</th><th scope="col">Jugador</th><th scope="col">Puntos</th><th scope="col">Precisión</th><th scope="col">Combo máx.</th><th scope="col">Aciertos / fallos</th><th scope="col">Modificadores</th><th scope="col">Juego</th><th scope="col">Fecha UTC</th>${showReplays ? '<th scope="col">Repetición</th>' : ""}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}
async function level(id, query, leaderboardOnly, signal) {
  const data = await api(`/levels/${encode(id)}`, { signal, auth: false });
  if (signal.aborted) return;
  const item = data.level,
    versions = data.versions;
  if (!versions?.length)
    throw new Error("Este nivel todavía no tiene una versión publicada.");
  const ver =
    versions.find((x) => String(x.version) === query.get("version")) ||
    versions.find((x) => x.version === item.version) ||
    versions[0];
  const base = href(leaderboardOnly ? "ranking" : "level", id);
  const versionParam = `?version=${encode(ver.version)}`;
  const back = leaderboardOnly ? "#/rankings" : "#/explore";
  const downloadUrl = assetUrl(ver.downloadUrl);
  const owner = session.user?.id === item.authorId;
  title(leaderboardOnly ? "Ranking · " + item.title : item.title);
  main.innerHTML = `<div class="page-body"><p class="breadcrumb"><a href="${back}">${leaderboardOnly ? "Rankings" : "Explorador"}</a> / ${esc(item.title)}</p>
    <section class="detail-hero">${cover(ver.coverUrl || (!query.has("version") ? item.coverUrl : ""), item.title)}<div>${badge(item.difficulty)}
      <h1>${esc(item.title)}</h1><p class="by">Por <a class="text-link" href="${esc(href("profile", item.authorId))}">${esc(item.authorName)}</a></p>
      <div class="meta"><span>${num(item.bpm)} BPM</span><span>${num(item.downloads)} descargas</span><span>${esc(date(ver.createdAt))} UTC</span></div>
      ${!leaderboardOnly ? `<p class="description">${esc(item.description)}</p>` : ""}
      <div class="controls">${leaderboardOnly ? btn(href("level", id) + versionParam, "Ver nivel", "outline") : downloadUrl ? `<a class="btn lime" href="${esc(downloadUrl)}" download>Descargar ZIP · ${bytes(ver.size)}</a>` : ""}
      ${owner && !leaderboardOnly ? btn(href("edit", id), "Publicar actualización") : ""}</div></div>
    </section>
    <section class="version-block"><label>Versión del nivel<select id="version">${versions.map((v) => `<option value="${esc(v.version)}"${v.version === ver.version ? " selected" : ""}>Versión ${esc(v.version)}</option>`).join("")}</select></label>
      <div>${
        leaderboardOnly
          ? `<p class="muted-text">Puntuaciones de la versión ${esc(ver.version)}.</p>`
          : `<p class="hint">Huella SHA-256</p><code>${esc(ver.sha256)}</code><div class="meta"><span>${num(ver.noteCount)} notas</span><span>${duration(ver.durationMs)} de mapa</span></div>`
      }</div></section>
    <section aria-labelledby="ranking-title"><div class="section-head"><h2 class="subhead" id="ranking-title">Ranking mundial</h2>${!leaderboardOnly ? `<a class="text-link" href="${esc(href("ranking", id) + versionParam)}">Ver clasificación</a>` : ""}</div><div id="board" aria-live="polite"></div></section>
    ${!leaderboardOnly ? `<div id="level-actions"></div>` : ""}</div>`;
  document.getElementById("version").onchange = (event) => {
    location.hash = base + "?version=" + encode(event.target.value);
  };
  if (!leaderboardOnly) levelActions(id, owner, signal);
  const target = document.getElementById("board");
  if (ver.rankable === false) {
    target.innerHTML = state(
      "Versión sin clasificación",
      "Puedes jugar este mapa. Su tipo de notas aún no admite puntuaciones mundiales.",
    );
    return;
  }
  async function refresh() {
    loading(target);
    try {
      const { items } = await api(
        `/levels/${encode(id)}/versions/${encode(ver.version)}/ranking`,
        { signal, auth: false },
      );
      target.innerHTML = scoreTable(items);
    } catch (error) {
      failure(target, error, refresh);
    }
  }
  await refresh();
}
function levelActions(id, owner, signal) {
  const target = document.getElementById("level-actions");
  if (!session.user) {
    const next = encode(location.hash.slice(1));
    target.innerHTML = `<div class="controls"><a class="text-link" href="#/auth?next=${esc(next)}">Entrar para denunciar este nivel</a></div>`;
    return;
  }
  target.innerHTML = `<details class="panel"><summary>${owner ? "Gestionar este nivel" : "Denunciar este nivel"}</summary>${
    owner
      ? '<div class="controls"><button type="button" id="remove" class="btn danger">Eliminar nivel</button></div>'
      : '<form class="stack" id="report"><label>Motivo de la denuncia<textarea name="reason" required minlength="5" maxlength="500"></textarea></label><div><button class="btn outline">Enviar denuncia</button></div></form>'
  }<p id="action-feedback" class="feedback" role="status"></p></details>`;
  const feedback = document.getElementById("action-feedback");
  if (owner) {
    const remove = document.getElementById("remove");
    remove.onclick = async () => {
      if (
        !window.confirm(
          "¿Eliminar este nivel y retirar sus versiones del catálogo?",
        )
      )
        return;
      remove.disabled = true;
      try {
        await api(`/levels/${encode(id)}`, { method: "DELETE", signal });
        location.hash = href("profile", session.user.id);
      } catch (error) {
        if (!signal.aborted) note(feedback, error.message, "error");
        remove.disabled = false;
      }
    };
  } else {
    const form = document.getElementById("report");
    form.onsubmit = async (event) => {
      event.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        await api(`/levels/${encode(id)}/reports`, {
          method: "POST",
          body: formValues(form),
          signal,
        });
        form.hidden = true;
        note(feedback, "Denuncia enviada al equipo de moderación.", "ok");
      } catch (error) {
        if (!signal.aborted) note(feedback, error.message, "error");
        button.disabled = false;
      }
    };
  }
}
async function profile(id, signal) {
  const { user, levels } = await api(`/profiles/${encode(id)}`, {
    signal,
    auth: session.user?.id === id,
  });
  if (signal.aborted) return;
  const own = user.id === session.user?.id,
    role = own ? session.user.role : user.role;
  const visible = levels.filter((item) => item.status !== "hidden");
  const hidden = own ? levels.filter((item) => item.status === "hidden") : [];
  title(user.username);
  main.innerHTML =
    head(
      "Perfil de jugador",
      user.username,
      `${roleNames[role] || "Jugador"} · En la comunidad desde ${date(user.createdAt)} (UTC).`,
    ) +
    `<div class="page-body">${own ? `<div class="profile-tools"><div class="controls">${btn("#/publish", "Publicar nivel", "lime")}${["moderator", "admin"].includes(role) ? btn("#/admin", "Moderación") : ""}<button type="button" class="btn quiet" id="signout">Cerrar sesión</button></div><p id="logout-feedback" class="feedback" role="status"></p></div>` : ""}
    <div class="section-head"><h2>Niveles publicados</h2>${visible.length ? `<a class="text-link" href="#/explore?author=${encode(user.id)}">Ver todos</a>` : ""}</div>${visible.length ? cards(visible) : state("Todavía no hay niveles", "Las publicaciones de este jugador aparecerán aquí.", own ? btn("#/publish", "Publicar un nivel") : "")}
    ${hidden.length ? `<section><h2 class="subhead">Niveles ocultos por moderación</h2>${hidden.map((item, index) => `<article class="report-row"><h3>${esc(item.title)}</h3><button type="button" data-remove-hidden="${index}" class="btn danger small">Eliminar nivel</button></article>`).join("")}<p class="feedback" role="status" id="hidden-feedback"></p></section>` : ""}</div>`;
  main.querySelectorAll("[data-remove-hidden]").forEach((button) => {
    const item = hidden[Number(button.dataset.removeHidden)];
    button.onclick = async () => {
      if (
        !window.confirm(
          `¿Eliminar el nivel «${item.title}» y todas sus versiones?`,
        )
      )
        return;
      button.disabled = true;
      try {
        await api(`/levels/${encode(item.id)}`, { method: "DELETE", signal });
        await profile(id, signal);
      } catch (error) {
        if (!signal.aborted)
          note(
            document.getElementById("hidden-feedback"),
            error.message,
            "error",
          );
        button.disabled = false;
      }
    };
  });
  if (own)
    document.getElementById("signout").onclick = async () => {
      const button = document.getElementById("signout");
      button.disabled = true;
      try {
        await logout();
        location.hash = "#/";
      } catch (error) {
        note(
          document.getElementById("logout-feedback"),
          error.message,
          "error",
        );
        button.disabled = false;
      }
    };
}
async function render(focus = true) {
  navigation?.abort();
  navigation = new AbortController();
  const signal = navigation.signal;
  let name;
  try {
    const fragment = location.hash.slice(1);
    const [pathname, search = ""] = fragment.split("?", 2);
    const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
    name = parts[0] || "home";
    const id = parts[1],
      query = new URLSearchParams(search);
    highlight(name);
    accountNav();
    if (focus) {
      window.scrollTo({ top: 0, behavior: "instant" });
      main.focus({ preventScroll: true });
    }
    loading(main);
    if (parts.length > 2) throw new Error("No se encontró esta página.");
    switch (name) {
      case "home":
        return await home(signal);
      case "explore":
      case "rankings":
        return await explore(name === "rankings", query, signal);
      case "level":
      case "ranking":
        if (id) return await level(id, query, name === "ranking", signal);
        break;
      case "profile":
        if (id) return await profile(id, signal);
        break;
      case "auth":
        return await account(query, signal);
      case "connect":
        if (id) return await connectGame(id, signal);
        break;
      case "publish":
        return await publish(null, signal);
      case "edit":
        if (id) return await publish(id, signal);
        break;
      case "admin":
        return await moderation(signal);
    }
    title("Página no encontrada");
    main.innerHTML =
      head("Navegación", "Página no encontrada") +
      btn("#/", "Volver al inicio");
  } catch (error) {
    if (!signal.aborted) {
      title("No se pudo cargar");
      failure(main, error, () => render(false));
    }
  }
}
document.querySelector(".skip").onclick = (event) => {
  event.preventDefault();
  main.focus();
};
document.addEventListener(
  "error",
  (event) => {
    if (
      event.target instanceof HTMLImageElement &&
      event.target.closest(".cover")
    )
      event.target.hidden = true;
  },
  true,
);
window.addEventListener("yarm-session", accountNav);
window.addEventListener("hashchange", () => render());
accountNav();
render(false);
