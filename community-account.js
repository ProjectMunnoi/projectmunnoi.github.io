import {
  api,
  config,
  encode,
  loadTurnstile,
  session,
  setSession,
  sha256,
  uploadFile,
} from "./community-api.js";
import {
  main,
  difficulty,
  esc,
  num,
  bytes,
  date,
  href,
  btn,
  options,
  head,
  state,
  loading,
  failure,
  note,
  requireSignIn,
  title,
  formValues,
  safeNext,
} from "./community-ui.js";
async function account(query, signal) {
  const register = query.get("mode") === "register";
  const dest = safeNext(query.get("next")),
    nextParam = encode(dest);
  const label = register ? "Crear cuenta" : "Iniciar sesión";
  title(label);
  if (session.user) {
    main.innerHTML =
      head("Cuenta", session.user.username) +
      state(
        "Sesión activa",
        `Has iniciado sesión como ${session.user.username}.`,
        btn(
          dest === "/" ? href("profile", session.user.id) : "#" + dest,
          "Continuar",
          "lime",
        ),
      );
    return;
  }
  main.innerHTML =
    head(
      "YARM Community",
      label,
      register
        ? "Crea tu perfil para publicar niveles y guardar puntuaciones."
        : "Accede a tus publicaciones y vincula el juego a tu cuenta.",
    ) +
    `<div class="form-shell panel"><nav class="tabs" aria-label="Opciones de cuenta"><a href="#/auth?next=${esc(nextParam)}"${register ? "" : ' aria-current="page"'}>Entrar</a><a href="#/auth?mode=register&amp;next=${esc(nextParam)}"${register ? ' aria-current="page"' : ""}>Crear cuenta</a></nav>
    <form class="stack" id="account-form"><label>Nombre de usuario<input name="username" required minlength="3" maxlength="28" pattern="(?:[A-Za-z0-9_]|-){3,28}" title="De 3 a 28 letras, números, guiones o guiones bajos" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
    <label>Contraseña<input name="password" type="password" required ${register ? 'minlength="12"' : ""} maxlength="128" autocomplete="${register ? "new-password" : "current-password"}">${register ? '<span class="hint">Al menos 12 caracteres.</span>' : ""}</label>
    <div id="human-check"></div><p class="feedback" role="status" id="account-feedback">Cargando verificación…</p>
    <div class="controls"><button type="submit" class="btn lime" disabled>${label}</button></div></form></div>`;
  const form = document.getElementById("account-form"),
    feedback = document.getElementById("account-feedback");
  const button = form.querySelector("button");
  let widget = null,
    token = "",
    busy = false;
  try {
    const cfg = await config();
    if (signal.aborted) return;
    if (!cfg.turnstileSiteKey)
      throw new Error(
        "La verificación de cuentas todavía no está configurada en el servidor.",
      );
    const turnstile = await loadTurnstile();
    if (signal.aborted) return;
    note(feedback, "");
    widget = turnstile.render("#human-check", {
      sitekey: cfg.turnstileSiteKey,
      theme: "dark",
      language: "es",
      action: register ? "register" : "login",
      callback: (value) => {
        token = value;
        if (!busy) button.disabled = false;
        note(feedback, "");
      },
      "expired-callback": () => {
        token = "";
        button.disabled = true;
        note(feedback, "Completa de nuevo la verificación.");
      },
      "error-callback": () => {
        token = "";
        button.disabled = true;
        note(
          feedback,
          "No se pudo verificar la solicitud. Revisa la conexión y reintenta.",
          "error",
        );
      },
    });
    signal.addEventListener(
      "abort",
      () => {
        if (widget !== null) turnstile.remove(widget);
      },
      { once: true },
    );
  } catch (error) {
    if (!signal.aborted) {
      note(feedback, error.message, "error");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn outline small";
      retry.textContent = "Reintentar verificación";
      retry.onclick = () => account(query, signal);
      document.getElementById("human-check").append(retry);
    }
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!token || busy) return;
    busy = true;
    button.disabled = true;
    note(feedback, register ? "Creando cuenta…" : "Iniciando sesión…");
    try {
      const fields = formValues(form);
      const data = await api(register ? "/auth/register" : "/auth/login", {
        method: "POST",
        auth: false,
        body: {
          username: fields.username.trim(),
          password: fields.password,
          turnstileToken: token,
        },
        signal,
      });
      setSession(data);
      form.reset();
      location.hash = dest === "/" ? href("profile", data.user.id) : "#" + dest;
    } catch (error) {
      if (!signal.aborted) {
        note(feedback, error.message, "error");
        token = "";
        if (widget !== null) window.turnstile.reset(widget);
      }
    } finally {
      busy = false;
    }
  };
}
async function logout() {
  await api("/auth/logout", { method: "POST" });
  setSession(null);
}
async function connectGame(challenge, signal) {
  title("Conectar el juego");
  main.innerHTML =
    head("Autorización de Unity", "Conectar el juego") +
    `<div class="form-shell" id="connect"></div>`;
  const target = document.getElementById("connect");
  if (!/^[a-f\d]{64}$/i.test(challenge)) {
    target.innerHTML = state(
      "Enlace de conexión inválido",
      "Abre una solicitud nueva desde YARM.",
    );
    return;
  }
  if (!session.user) {
    target.innerHTML = requireSignIn(
      "Entra para autorizar la sesión que abriste desde YARM.",
    );
    return;
  }
  target.innerHTML = `<div class="panel stack"><h2 class="subhead">Autorizar como ${esc(session.user.username)}</h2><p>El juego que abrió este enlace podrá publicar niveles y enviar puntuaciones con tu cuenta. Continúa si iniciaste la conexión desde tu copia de YARM.</p><div class="controls"><button type="button" id="approve" class="btn lime">Autorizar el juego</button>${btn("#/", "Cancelar")}</div><p class="feedback" role="status"></p></div>`;
  const approve = document.getElementById("approve");
  approve.onclick = async () => {
    approve.disabled = true;
    try {
      await api("/auth/connect", {
        method: "POST",
        body: { challenge },
        signal,
      });
      target.innerHTML = state(
        "Juego autorizado",
        "Regresa a YARM para completar la conexión.",
        btn("#/", "Volver al inicio"),
      );
    } catch (error) {
      if (!signal.aborted)
        note(target.querySelector(".feedback"), error.message, "error");
      approve.disabled = false;
    }
  };
}

async function publish(id, signal) {
  const label = id ? "Publicar actualización" : "Publicar nivel";
  title(label);
  if (!session.user) {
    main.innerHTML =
      head("Creadores", label) +
      requireSignIn(
        "Necesitas una cuenta para publicar y gestionar tus niveles.",
      );
    return;
  }
  const [cfg, data] = await Promise.all([
    config(),
    id ? api(`/levels/${encode(id)}`, { signal }) : Promise.resolve({}),
  ]);
  if (signal.aborted) return;
  const previous = data.level || {};
  if (id && previous.authorId !== session.user.id) {
    main.innerHTML =
      head("Creadores", label) +
      state(
        "Edición restringida",
        "Solo el autor puede publicar una nueva versión.",
      );
    return;
  }
  main.innerHTML =
    head(
      "Creadores",
      label,
      id
        ? `Añade una versión de ${previous.title}. Cada versión conserva su clasificación.`
        : "Comparte un ZIP jugable exportado desde YARM.",
    ) +
    `<div class="form-shell panel"><form class="stack" id="upload"><fieldset class="stack fields"><label>Título<input name="title" required maxlength="100" value="${esc(previous.title)}"></label>
    <label>Descripción<textarea name="description" maxlength="2000">${esc(previous.description)}</textarea></label>
    <div class="pair"><label>BPM<input type="number" name="bpm" step="any" min="1" max="1500" required value="${esc(previous.bpm)}"></label>
    <label>Dificultad<select name="difficulty" required>${options(difficulty, previous.difficulty || "normal")}</select></label></div>
    <label>Paquete del nivel<input type="file" name="archive" required accept=".zip,application/zip"><span class="hint">Incluye levelinfo.txt, chart, efectos y audio en un ZIP de hasta ${bytes(cfg.maxLevelBytes)}. Se admiten escenarios de datos con recursos locales.</span></label>
    <label>Portada (opcional)<input type="file" name="cover" accept="image/png,image/jpeg,.png,.jpg,.jpeg"><span class="hint">PNG o JPEG, hasta ${bytes(cfg.maxCoverBytes)}.</span></label></fieldset>
    <progress hidden max="100" value="0" aria-label="Progreso de la publicación"></progress>
    <p class="feedback" role="status"></p>
    <div class="controls"><button class="btn lime" type="submit">${label}</button><button id="stop" class="btn quiet" type="button" hidden>Interrumpir</button><button id="reset-upload" class="btn quiet" type="button" hidden>Elegir otros archivos</button></div></form></div>`;
  const form = document.getElementById("upload"),
    fields = form.querySelector("fieldset"),
    primary = form.querySelector("[type=submit]");
  const stop = document.getElementById("stop"),
    reset = document.getElementById("reset-upload"),
    feedback = form.querySelector(".feedback"),
    progress = form.querySelector("progress");
  let reservation = null,
    stage = 0,
    inputs = null,
    controller = null;
  signal.addEventListener("abort", () => controller?.abort(), { once: true });
  stop.onclick = () => controller?.abort();
  reset.onclick = () => {
    reservation = null;
    stage = 0;
    inputs = null;
    fields.disabled = false;
    reset.hidden = true;
    progress.hidden = true;
    primary.textContent = label;
    note(feedback, "");
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (controller) return;
    controller = new AbortController();
    const sendSignal = controller.signal;
    reset.hidden = true;
    stop.hidden = false;
    primary.disabled = true;
    progress.hidden = false;
    progress.value = 0;
    try {
      if (!inputs) {
        const values = formValues(form),
          archive = values.archive,
          art = values.cover;
        if (!archive.size || !/\.zip$/i.test(archive.name))
          throw new Error("Selecciona un ZIP de nivel válido.");
        if (archive.size > cfg.maxLevelBytes)
          throw new Error(`El paquete supera ${bytes(cfg.maxLevelBytes)}.`);
        let coverType = "";
        if (art?.size) {
          if (art.size > cfg.maxCoverBytes)
            throw new Error(`La portada supera ${bytes(cfg.maxCoverBytes)}.`);
          coverType =
            art.type ||
            (/\.png$/i.test(art.name)
              ? "image/png"
              : /\.jpe?g$/i.test(art.name)
                ? "image/jpeg"
                : "");
          if (!["image/png", "image/jpeg"].includes(coverType))
            throw new Error("Selecciona una portada PNG o JPEG.");
        }
        note(feedback, "Calculando la huella SHA-256…");
        const digest = await sha256(archive);
        if (sendSignal.aborted)
          throw new DOMException("Envío interrumpido", "AbortError");
        inputs = {
          archive,
          art,
          coverType,
          meta: {
            title: values.title.trim(),
            description: values.description.trim(),
            bpm: Number(values.bpm),
            difficulty: values.difficulty,
            size: archive.size,
            sha256: digest,
            coverSize: art?.size || 0,
            coverType,
          },
        };
        if (id) inputs.meta.levelId = id;
      }
      fields.disabled = true;
      if (!reservation) {
        note(feedback, "Reservando espacio para el nivel…");
        reservation = await api("/uploads", {
          method: "POST",
          body: inputs.meta,
          signal: sendSignal,
        });
      }
      if (stage === 0) {
        note(feedback, "Subiendo el ZIP…");
        await uploadFile(
          `/uploads/${encode(reservation.id)}/package`,
          inputs.archive,
          "application/zip",
          sendSignal,
          (loaded, total) => {
            progress.value = 6 + (78 * loaded) / total;
          },
        );
        stage = 1;
      }
      if (stage === 1 && inputs.art?.size) {
        note(feedback, "Subiendo la portada…");
        await uploadFile(
          `/uploads/${encode(reservation.id)}/cover`,
          inputs.art,
          inputs.coverType,
          sendSignal,
          (loaded, total) => {
            progress.value = 84 + (10 * loaded) / total;
          },
        );
      }
      stage = 2;
      progress.value = 95;
      note(feedback, "Validando y publicando el nivel…");
      let published;
      try {
        published = await api(`/uploads/${encode(reservation.id)}/publish`, {
          method: "POST",
          signal: sendSignal,
        });
      } catch (error) {
        if (sendSignal.aborted) throw error;
        // A lost response may follow a successful publication. Resolve only this exact version and digest.
        const found = await api(`/levels/${encode(reservation.levelId)}`, {
          signal: sendSignal,
          auth: false,
        }).catch(() => null);
        if (
          !found?.versions?.some(
            (v) =>
              v.version === reservation.version &&
              v.sha256 === inputs.meta.sha256,
          )
        )
          throw error;
        published = reservation;
      }
      progress.value = 100;
      note(feedback, "Nivel publicado.", "ok");
      location.hash =
        href("level", published.levelId) +
        "?version=" +
        encode(published.version);
    } catch (error) {
      if (!signal.aborted) {
        note(
          feedback,
          error.name === "AbortError" ? "Envío interrumpido." : error.message,
          "error",
        );
        if (reservation) {
          reset.hidden = false;
          primary.textContent = "Reintentar publicación";
        } else {
          inputs = null;
          fields.disabled = false;
        }
      }
    } finally {
      controller = null;
      primary.disabled = false;
      stop.hidden = true;
    }
  };
}
async function moderation(signal) {
  title("Moderación");
  if (!session.user) {
    main.innerHTML =
      head("Administración", "Moderación") +
      requireSignIn("Accede con tu cuenta de moderación.");
    return;
  }
  const { user } = await api("/me", { signal });
  if (signal.aborted) return;
  if (!["admin", "moderator"].includes(user.role)) {
    main.innerHTML =
      head("Administración", "Moderación") +
      state(
        "Acceso restringido",
        "Esta vista requiere permisos de moderación.",
      );
    return;
  }
  main.innerHTML =
    head("Administración", "Moderación") +
    `<div class="page-body">${user.role === "admin" ? '<section><h2 class="subhead">Consumo de servicios</h2><div id="metrics" aria-live="polite"></div></section>' : ""}<section><h2 class="subhead">Denuncias</h2><div id="reports" aria-live="polite"></div></section></div>`;
  const metrics = document.getElementById("metrics"),
    reports = document.getElementById("reports");
  async function loadMetrics() {
    loading(metrics);
    try {
      const m = await api("/admin/metrics", { signal });
      const fields = [
        ["Proveedor de archivos", m.storageProvider || "—"],
        ["Almacenamiento utilizado", bytes(m.storageBytes)],
        ["Espacio reservado", bytes(m.reservedBytes)],
        ["Tope de almacenamiento", bytes(m.storageLimit)],
        ["Archivos publicados", num(m.files)],
        ["Solicitudes a la API", num(m.apiRequests)],
        ["Lecturas de almacenamiento", num(m.storageReads ?? m.r2Reads)],
        ["Escrituras de almacenamiento", num(m.storageWrites ?? m.r2Writes)],
        ["Borrados de almacenamiento", num(m.storageDeletes)],
        ["Coste estimado (USD)", num(m.estimatedUsd ?? m.estimatedR2Usd)],
      ];
      metrics.innerHTML = `<p class="muted-text">Periodo mensual · ${esc(m.period)}</p><dl class="metrics">${fields.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
    } catch (error) {
      failure(metrics, error, loadMetrics);
    }
  }
  async function loadReports() {
    loading(reports);
    try {
      const { items } = await api("/admin/reports", { signal });
      if (!items.length) {
        reports.innerHTML = state(
          "Bandeja vacía",
          "No hay denuncias registradas.",
        );
        return;
      }
      const statusNames = {
        open: "Abierta",
        dismiss: "Descartada",
        hide: "Nivel oculto",
        restore: "Nivel restaurado",
      };
      reports.innerHTML = items
        .map((r, index) => {
          const name = esc(r.title || r.levelId);
          const actions = [];
          if (r.status === "open")
            actions.push(
              '<button type="button" data-action="dismiss" class="btn outline small">Descartar</button>',
            );
          if (r.levelStatus === "public" && r.status === "open")
            actions.push(
              '<button type="button" data-action="hide" class="btn danger small">Ocultar nivel</button>',
            );
          if (r.levelStatus === "hidden")
            actions.push(
              '<button type="button" data-action="restore" class="btn outline small">Restaurar nivel</button>',
            );
          return `<article class="report-row"><div><p class="hint">${esc(statusNames[r.status] || r.status)} · ${esc(date(r.createdAt))} UTC</p><h3>${r.levelStatus === "public" ? `<a href="${esc(href("level", r.levelId))}">${name}</a>` : name}</h3><p>${esc(r.reason)}</p><p class="feedback" role="status"></p></div>
            <div class="controls" data-index="${index}">${actions.join("")}</div></article>`;
        })
        .join("");
      reports.querySelectorAll("[data-action]").forEach((button) => {
        button.onclick = async () => {
          const controls = button.parentElement,
            r = items[Number(controls.dataset.index)],
            action = button.dataset.action;
          if (
            action === "hide" &&
            !window.confirm(
              `¿Ocultar el nivel «${r.title || r.levelId}» del catálogo?`,
            )
          )
            return;
          controls.querySelectorAll("button").forEach((b) => {
            b.disabled = true;
          });
          try {
            await api(`/admin/reports/${encode(r.id)}`, {
              method: "PATCH",
              body: { action },
              signal,
            });
            await loadReports();
          } catch (error) {
            if (!signal.aborted)
              note(
                controls.parentElement.querySelector(".feedback"),
                error.message,
                "error",
              );
            controls.querySelectorAll("button").forEach((b) => {
              b.disabled = false;
            });
          }
        };
      });
    } catch (error) {
      failure(reports, error, loadReports);
    }
  }
  await Promise.all([loadReports(), ...(metrics ? [loadMetrics()] : [])]);
}
export { account, connectGame, logout, moderation, publish };
